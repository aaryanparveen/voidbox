# VOIDBOX

VOIDBOX is a Linux VM that runs entirely in your browser. There's no backend, no server, no sign-up. Open the page and a real x86 Linux kernel boots in a few seconds inside the tab, using v86 compiled to WebAssembly. You get a terminal, a tabbed code editor, a file explorer, GitHub import, snapshots, and HTTP networking through your own browser. Everything stays in your browser.

![Main](assets/main.png)

Want the guided tour? Open `/demo.html` (the "How it works" link in the app) for a scroll-through explainer of everything below.

---

## Running it

```
git clone https://github.com/aaryanparveen/voidbox.git
cd voidbox
npm install
npm run dev
```

`npm run build` gives you static files in `dist/` you can put on any static host. The v86 runtime comes from the pinned `v86` npm package, and the BIOS and Linux images live in `public/v86`.

---

## Images

| Image | Kernel | Size | Notes |
| --- | --- | --- | --- |
| Buildroot 6.8 (default) | Linux 6.8 | 10 MB | virtio networking, 9p shared folder, busybox 1.36, lua |
| Buildroot 2.6 | Linux 2.6.34 | 5.4 MB | the original tiny image, no PCI so no networking |
| Custom | any | any | ISO or bzImage from a CORS-enabled URL, must use a serial console |

Pick one in **New VM**, along with memory, networking and whether to keep the workspace. You can run up to four VMs side by side.

![Boot](assets/boot.png)

---

## How it works

**Two serial ports.** `ttyS0` is your terminal (xterm.js). On boot voidbox logs in, mounts a tmpfs at `/workspace`, and starts a second, hidden shell on `ttyS1`. Every file operation goes over that control line, wrapped in control-character markers so the app knows exactly where each answer starts and ends, plus its exit code. Nothing is ever typed into your terminal behind your back.

**Moving files.** On images with a virtio 9p share (Buildroot 6.8) the browser drops bytes straight into the guest: about a megabyte in half a second. Everywhere else, files are base64-encoded and streamed over `ttyS1` in acknowledged chunks and decoded with `uudecode`. voidbox probes 9p at boot and falls back to serial automatically if it misbehaves.

**Editing.** CodeMirror with tabs, real syntax highlighting (shell, lua, C, JS/TS, Python, Markdown, YAML, TOML and more), dirty tracking, and autosave about a second after you stop typing (toggle it in Settings).

**Files.** Create, rename (F2), delete, drag files or whole folders onto any folder to upload them, and download any file, or any folder as `.tar.gz`.

**Workspace persistence.** `/workspace` lives in RAM. Every two seconds voidbox asks the guest whether anything changed; if so, the folder is tarred, gzipped and saved to IndexedDB. The next boot restores it before you type. Wipe it any time from the explorer menu.

**Snapshots.** Save the full machine (CPU, RAM, devices) under a name, restore it later as a new VM exactly where it was, export it as a `.voidbox` file, and import it on another machine.

**GitHub import.** Paste `owner/repo` or any GitHub URL, including `/tree/branch/subdir`. One API call fetches the file list, file contents come from raw.githubusercontent.com (no rate limit), and everything lands in the VM as a single tarball. README setup commands are offered as suggestions to paste, never run automatically. Add a token in Settings for private repos or a higher API limit.

**Networking.** The guest's network card is wired to v86's fetch backend: DHCP and DNS are answered locally and HTTP requests become `fetch()` calls from the page. That means plain HTTP to CORS-enabled sites, with no relay server in between.

![How it works](assets/demo.png)

---

## Todo

- OPFS-backed folders for projects bigger than RAM.
- A WISP or relay option for full TCP networking.
