# Axis setup

How to run Axis on your machine from this repo.

## Requirements

- Node.js 18 or newer
- npm (comes with Node.js)

Check:

```bash
node --version
npm --version
```

## Install

From the project folder:

```bash
npm install
```

## Run

```bash
npm start
```

For a developer launch (DevTools available):

```bash
npm run dev
```

## Useful commands

| Command | What it does |
|---------|----------------|
| `npm start` | Start Axis |
| `npm run dev` | Start Axis with developer flags |
| `npm run i18n:sync` | Fill missing UI translations offline |
| `npm run build` | Build the app with electron-builder |
| `npm run dist` | Build installers (no publish) |
| `npm run dist:mac` | macOS `.dmg` with custom drag-to-Applications background |
| `npm run generate:dmg-background` | Regenerate `assets/dmg/background.png` only |

## Build installers

```bash
npm run dist
```

Output goes in `dist/`. What you get depends on your OS (for example `.dmg` on macOS, `.exe` on Windows, `.AppImage` on Linux).

## First-run onboarding (preview)

Setup runs once until you finish or skip it. To see onboarding again **without changing repo code**, reset the flag in your local Axis data (quit Axis first):

**macOS**

```bash
node -e "
const fs=require('fs'); const path=require('path'); const os=require('os');
const base=path.join(os.homedir(),'Library','Application Support','Axis');
const names=['config.json', ...fs.readdirSync(base).filter(f=>/^profile-.+\\.json$/.test(f))];
for (const name of names) {
  const file=path.join(base,name);
  if (!fs.existsSync(file)) continue;
  const j=JSON.parse(fs.readFileSync(file,'utf8'));
  j.onboardingCompleted=false;
  fs.writeFileSync(file, JSON.stringify(j));
  console.log('preview', name);
}
"
```

Then run `npm start` again.

## License in setup

First-time setup includes a **GPL v3** step after **Welcome**. You must accept before **Continue** or **Skip setup** — declining closes Axis. Acceptance is saved on the profile as `licenseAccepted` during setup only (no separate per-profile license gate after setup).

## If something fails

**`npm install` fails**

```bash
npm cache clean --force
rm -rf node_modules package-lock.json
npm install
```

On macOS or Linux you may need to fix folder permissions instead of using `sudo` for npm.

**Axis will not start**

1. Confirm Node.js is 18+.
2. Reinstall dependencies with the steps above.
3. Try `npm run dev` and check the terminal for errors.

## Project layout (short)

- `src/main.js` - Electron main process
- `src/renderer.js` - Browser UI
- `src/index.html` / `src/styles.css` - Shell layout, onboarding, and styles
- `src/settings.html` / `src/settings-app.js` - Settings
- `src/axis-i18n.js`, curated `axis-locale-packs*.js`, and auto `axis-locale-split.js` - UI languages
- `scripts/` - Launch, i18n sync, and build helpers

## Notes

- Fully quit Axis before testing main-process or preload changes.
- Do not commit secrets or API keys into the repo.
- UI language and New Tab widgets are per profile unless Universal language is on.
- License text: see `LICENSE.md` (GNU GPL v3).
