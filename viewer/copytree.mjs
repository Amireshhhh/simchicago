// Copies for the built site. Symlinks are replaced by the files they point to (dereference): Node's cpSync otherwise
// rewrites a relative link into an absolute path inside the source tree, which dangles once that tree is gone
// (the basemap fonts of terminal-data hold 252 such links; live.yml restores the cached site without the source,
// and every live.yml publish failed from 2026-12-09 on "File removed before we read it").
import { readdirSync, lstatSync, statSync, mkdirSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';

// cpSync's dereference option does not reach links below the top directory (Node 22), so the walk is done here:
// statSync follows each link, and the target's bytes are written as a regular file.
export function copyTree(src, dst, filter = () => true) {
  if (!filter(src)) return;
  if (!statSync(src).isDirectory()) { copyFileSync(src, dst); return; }
  mkdirSync(dst, { recursive: true });
  for (const name of readdirSync(src)) copyTree(join(src, name), join(dst, name), filter);
}

/** every symlink under dir (the built site must hold none) */
export function symlinks(dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (lstatSync(p).isSymbolicLink()) out.push(p);
    else if (e.isDirectory()) out.push(...symlinks(p));
  }
  return out;
}
