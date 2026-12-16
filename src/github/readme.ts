const SHELL_LANGS = new Set(['', 'sh', 'bash', 'shell', 'console', 'terminal', 'zsh', 'shell-session', 'sh-session']);

const USEFUL = [
  /^(make|cmake|meson|ninja)\b/,
  /^(lua|luajit|sh|bash)\s/,
  /^\.\//,
  /^(gcc|cc|clang|tcc|g\+\+)\s/,
  /^(npm|pnpm|yarn|bun|node|deno)\b/,
  /^(python3?|pip3?|poetry|uv)\b/,
  /^(cargo|go|ruby|bundle|gem|java|mvn|gradle)\b/,
  /^(chmod|mkdir|cp|ln|cat|ls|export)\s/,
];

const CONTROL = /[\x00-\x1f\x7f-\x9f]/;

export function stripControl(s: string): string {
  return s.replace(/[\x00-\x1f\x7f-\x9f]/g, '');
}

const SKIP = [/^(git clone|cd |sudo |brew |apt|apk |choco |winget |curl .*\|\s*(sh|bash)|wget .*\|\s*(sh|bash))/, /^#/, /^\/\//];

export function suggestCommands(markdown: string, max = 8): string[] {
  const out: string[] = [];
  const lines = markdown.split(/\r?\n/);
  let inBlock = false;
  let lang = '';
  let fence = '';
  for (const raw of lines) {
    const line = raw.trimEnd();
    const m = /^\s*(```+|~~~+)\s*([\w-]*)/.exec(line);
    if (m && (!inBlock || m[1] === fence)) {
      if (!inBlock) {
        inBlock = true;
        fence = m[1];
        lang = m[2].toLowerCase();
      } else inBlock = false;
      continue;
    }
    if (!inBlock || !SHELL_LANGS.has(lang)) continue;
    let cmd = line.trim().replace(/^\$\s+/, '').replace(/^>\s+/, '');
    if (!cmd || cmd.endsWith('\\') || CONTROL.test(cmd)) continue;
    if (SKIP.some((r) => r.test(cmd))) continue;
    if (!USEFUL.some((r) => r.test(cmd))) continue;
    cmd = cmd.replace(/\s+#.*$/, '');
    if (!out.includes(cmd)) out.push(cmd);
    if (out.length >= max) break;
  }
  return out;
}
