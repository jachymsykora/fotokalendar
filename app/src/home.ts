/** Home screen: the list of named calendars, backups. */
import { cleanupPhotos, db, isOpenInEditor, requestPersistence } from './db.ts';
import { helpDialog, projectDialog } from './dialogs.ts';
import { eventCount } from './events.ts';
import {
  backupAll, backupProject, canPickFolder, canWriteTo, pickBackupDir, restoreBackup, uniqueName, type BackupDir,
} from './exporter.ts';
import type { Project } from './model.ts';
import { fmtDate, newId, pagesFor } from './model.ts';
import { confirmDialog, h, modal, pickFiles, plural, promptDialog, toast } from './ui.ts';

const open = (p: Project) => (location.hash = `#/kalendar/${p.id}`);
const day = (t: number) => new Date(t).toLocaleDateString('cs-CZ');
/** Has changes that are not in any backup yet (and something worth keeping). */
const needsBackup = (p: Project) => (p.photos.length > 0 || p.events.length > 0) && p.updated > (p.backedUp ?? 0);
const calendars = (n: number) => `${n} ${plural(n, 'kalendář', 'kalendáře', 'kalendářů')}`;

let thumbUrls: string[] = []; // object URLs of the card thumbnails, freed on every refresh

export async function showHome(root: HTMLElement, stale: () => boolean = () => false) {
  document.title = 'Fotokalendář';
  const list = h('div', { class: 'project-list' });
  const banner = h('div', { class: 'backup-banner' });
  const storage = h('p', { class: 'storage' });
  let busy = false; // one action at a time (no double clicks)
  const once = (fn: () => Promise<void>) => async () => {
    if (busy) return;
    busy = true;
    try { await fn(); } finally { busy = false; }
  };

  async function refresh() {
    const projects = (await db.listProjects()).sort((a, b) => b.updated - a.updated);
    if (stale()) return;
    for (const u of thumbUrls) URL.revokeObjectURL(u);
    thumbUrls = [];
    if (!projects.length) {
      list.replaceChildren(h('div', { class: 'empty-state' },
        h('p', {}, 'Zatím tu není žádný kalendář.'),
        h('button', { class: 'primary big', onclick: once(create) }, '+ Nový kalendář'),
      ));
    } else {
      list.replaceChildren(...(await Promise.all(projects.map((p) => card(p, projects)))));
    }
    const pending = projects.filter(needsBackup);
    banner.replaceChildren(...(pending.length ? [
      h('span', {}, '⚠ ', h('b', {}, calendars(pending.length)),
        ` ${plural(pending.length, 'má', 'mají', 'má')} změny, které nejsou v žádné záloze. Vymazání dat prohlížeče by je smazalo.`),
      h('button', { class: 'primary', onclick: once(backupEverything) }, 'Zálohovat vše…'),
    ] : []));
    banner.hidden = !pending.length;
    const est = await navigator.storage?.estimate?.();
    const persisted = await navigator.storage?.persisted?.();
    storage.textContent =
      'Kalendáře a fotky jsou uložené jen v tomto prohlížeči na tomto počítači' +
      (est?.usage ? ` (zabírají ${Math.round(est.usage / 1e6)} MB)` : '') +
      '. Vymazání dat prohlížeče by je smazalo – proto je pravidelně zálohujte (tlačítko Zálohovat vše).' +
      (persisted ? '' : ' (Prohlížeč zatím nepotvrdil trvalé uložení. Pomůže přidat si stránku do záložek nebo ji nainstalovat jako aplikaci.)');
  }

  /** Renaming or deleting a calendar that is open in another tab would be overwritten (or brought back) by it. */
  async function notOpenElsewhere(p: Project) {
    for (let i = 0; i < 4; i++) { // right after leaving the editor its lock is released a moment later
      if (!(await isOpenInEditor(p.id))) return true;
      await new Promise((r) => setTimeout(r, 150));
    }
    toast(`Kalendář „${p.name}“ je otevřený v jiné kartě nebo okně. Nejdřív ho tam zavřete.`, 'error');
    return false;
  }

  async function card(p: Project, all: Project[]) {
    const pages = pagesFor(p.start, p.end);
    const filled = pages.filter((pg) => p.pages[pg.key]).length;
    const firstPhoto = pages.map((pg) => p.pages[pg.key]).find(Boolean);
    const rec = firstPhoto && (await db.getPhoto(firstPhoto.photoId));
    let thumb: HTMLElement;
    if (rec) {
      const url = URL.createObjectURL(rec.thumb);
      thumbUrls.push(url);
      thumb = h('img', { class: 'project-thumb', src: url, alt: '' });
    } else {
      thumb = h('div', { class: 'project-thumb empty' }, '🗓');
    }
    const act = (label: string, title: string, fn: () => Promise<void>, cls = 'plain') =>
      h('button', { class: cls, title, onclick: (e: Event) => { e.stopPropagation(); void once(fn)(); } }, label);
    const pct = pages.length ? Math.round((filled / pages.length) * 100) : 0;
    const backup = needsBackup(p)
      ? h('span', { class: 'backup-state warn' }, p.backedUp ? `změny od zálohy ${day(p.backedUp)}` : 'bez zálohy')
      : h('span', { class: 'backup-state' }, p.backedUp ? `záloha ${day(p.backedUp)}` : '');
    return h('article', { class: 'project-card', tabindex: 0, onclick: () => open(p), onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === 'Enter') open(p); } },
      thumb,
      h('div', { class: 'project-info' },
        h('h2', {}, p.name),
        h('div', { class: 'project-range' }, pages.length ? `${fmtDate(pages[0].first)} – ${fmtDate(pages[pages.length - 1].last)}` : ''),
        h('div', { class: 'progress' }, h('div', { class: 'progress-bar', style: `width:${pct}%` })),
        h('div', { class: 'project-meta' },
          [`${filled} z ${pages.length} stran má fotku`, p.events.length ? eventCount(p.events.length) : '', `upraveno ${day(p.updated)}`].filter(Boolean).join(' · '),
          backup.textContent ? ' · ' : '', backup),
      ),
      h('div', { class: 'project-actions' },
        h('button', { class: 'primary', title: 'Otevřít kalendář', onclick: (e: Event) => { e.stopPropagation(); open(p); } }, 'Otevřít'),
        act('Přejmenovat', 'Změnit název', async () => {
          if (!(await notOpenElsewhere(p))) return;
          const n = await promptDialog('Přejmenovat kalendář', 'Nový název', p.name, (v) =>
            all.some((q) => q.id !== p.id && q.name.toLocaleLowerCase('cs') === v.toLocaleLowerCase('cs')) ? 'Tento název už má jiný kalendář.' : null);
          if (n) { await db.putProject({ ...p, name: n, updated: Date.now() }); await refresh(); }
        }),
        act('Kopie', 'Vytvořit kopii (stejné fotky i nastavení)', async () => {
          const name = uniqueName(`${p.name} – kopie`, all.map((q) => q.name));
          await db.putProject({ ...structuredClone(p), id: newId(), name, created: Date.now(), updated: Date.now(), backedUp: undefined });
          toast(`Vytvořena kopie „${name}“.`);
          await refresh();
        }),
        act('Zálohovat', 'Stáhnout zálohu tohoto kalendáře (fotky + nastavení v jednom souboru)', async () => {
          toast('Připravuji zálohu…');
          await backupProject(p);
          await refresh();
        }),
        act('Smazat', 'Smazat kalendář', async () => {
          if (!(await notOpenElsewhere(p))) return;
          const ok = await confirmDialog('Smazat kalendář?',
            `Kalendář „${p.name}“ se smaže i s rozmístěním fotek. Vaše původní fotky v počítači zůstanou. Smazání nejde vrátit (leda ze zálohy).`,
            'Smazat', true);
          if (!ok) return;
          await db.deleteProject(p.id);
          await cleanupPhotos();
          toast(`Kalendář „${p.name}“ byl smazán.`);
          await refresh();
        }, 'danger-outline'),
      ),
    );
  }

  async function create() {
    const p = await projectDialog();
    if (!p) return;
    await requestPersistence();
    open(p);
  }

  async function restore() {
    const [file] = await pickFiles('.zip,application/zip', false);
    if (!file) return;
    try {
      toast('Obnovuji ze zálohy…');
      const { restored, skipped } = await restoreBackup(file);
      await requestPersistence();
      const parts = [
        restored.length === 1 ? `Kalendář „${restored[0].name}“ byl obnoven.` : restored.length ? `Obnoveno: ${calendars(restored.length)}.` : '',
        skipped.length ? `${plural(skipped.length, 'Přeskočen', 'Přeskočeny', 'Přeskočeno')} ${calendars(skipped.length)}, které tu už ${plural(skipped.length, 'je', 'jsou', 'jsou')}: ${skipped.join(', ')}.` : '',
      ];
      toast(parts.filter(Boolean).join(' '), 'info', 8000);
      await refresh();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  /** All calendars and photos into one file: downloaded, or into a remembered folder (Edge/Chrome). */
  async function backupEverything() {
    const projects = await db.listProjects();
    if (!projects.length) { toast('Zatím není co zálohovat.'); return; }
    let dir = canPickFolder() ? ((await db.getBackupDir()) as BackupDir | undefined) : undefined;
    const last = Math.max(0, ...projects.map((p) => p.backedUp ?? 0));
    const status = h('p', { class: 'hint' });
    const body = h('div', { class: 'form' },
      h('p', {}, `Uloží všechny kalendáře (${projects.length}) i s fotkami do jednoho souboru. Ze zálohy je obnovíte tlačítkem `,
        h('b', {}, 'Obnovit ze zálohy'), ' – i na jiném počítači.'),
      h('p', { class: 'hint' }, last ? `Poslední záloha: ${day(last)}.` : 'Zatím jste nezálohovali.'),
      canPickFolder() ? h('p', { class: 'hint' }, dir
        ? `Ukládá se do složky „${dir.name}“. Tip: složka na flash disku nebo ve OneDrivu přežije i výměnu počítače.`
        : 'Tip: zvolte si složku (třeba na flash disku nebo ve OneDrivu) – příště se záloha uloží tam jedním kliknutím.') : null,
      status,
    );
    const buttons = [
      { label: 'Zrušit', value: 'cancel' },
      { label: 'Stáhnout soubor', value: 'download', kind: (dir || !canPickFolder() ? 'plain' : 'primary') as 'plain' | 'primary' },
      ...(canPickFolder() ? [
        ...(dir ? [{ label: 'Jiná složka…', value: 'pick' }] : []),
        { label: dir ? `Uložit do „${dir.name}“` : 'Uložit do složky…', value: dir ? 'folder' : 'pick', kind: (dir ? 'primary' : 'plain') as 'plain' | 'primary' },
      ] : []),
    ];
    await modal('Zálohovat vše', body, buttons, {
      validate: async (v) => {
        if (v === 'cancel') return true;
        try {
          if (v === 'pick') {
            dir = await pickBackupDir();
            await db.putBackupDir(dir);
          } else if (v === 'folder' && !(await canWriteTo(dir!))) {
            status.textContent = 'Prohlížeč do složky nedovolil zapisovat. Zkuste „Jiná složka…“ nebo „Stáhnout soubor“.';
            return false;
          }
          status.textContent = 'Připravuji zálohu…';
          const name = await backupAll(v === 'download' ? undefined : dir);
          toast(v === 'download' ? `Záloha stažena: ${name}` : `Záloha uložena do složky „${dir!.name}“: ${name}`, 'info', 8000);
          return true;
        } catch (e) {
          if ((e as Error).name === 'AbortError') return false; // folder picker cancelled
          status.textContent = `Zálohu se nepodařilo uložit: ${(e as Error).message}`;
          return false;
        }
      },
    });
    await refresh();
  }

  root.replaceChildren(
    h('header', { class: 'topbar' },
      h('h1', {}, 'Fotokalendář'),
      h('span', { class: 'spacer' }),
      h('button', { class: 'plain', title: 'Všechny kalendáře i s fotkami do jednoho souboru', onclick: once(backupEverything) }, 'Zálohovat vše…'),
      h('button', { class: 'plain', onclick: once(restore) }, 'Obnovit ze zálohy…'),
      h('button', { class: 'plain', onclick: () => helpDialog() }, 'Nápověda'),
      h('button', { class: 'primary', onclick: once(create) }, '+ Nový kalendář'),
    ),
    h('main', { class: 'home' },
      h('p', { class: 'lead' }, 'Dvoutýdenní kalendáře s fotkou. Každý kalendář má vlastní název, začátek a konec – třeba jeden pro každého oslavence.'),
      banner,
      list,
      h('footer', {},
        storage,
        h('p', {}, 'Jména, svátky a významné dny ověřeny podle ', h('a', { href: 'https://kalendar.beda.cz/', target: '_blank', rel: 'noopener' }, 'kalendar.beda.cz'), '.'),
      ),
    ),
  );
  banner.hidden = true;
  await refresh();
  cleanupPhotos().catch(() => {});
}
