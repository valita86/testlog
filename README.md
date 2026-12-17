# TestLog

A web app for mobile app testers and UX reviewers: fill in a guided form while you test, then generate a PDF or Excel report in one click. It works on phones, tablets and computers, including offline. No accounts, no server.

The app starts in English. Spanish is available in the language picker on the home screen.

## Using it

- **To try it right away:** double-click `index.html`. Opened this way, generating reports needs an internet connection and the app can't be installed.
- **To install it and use it offline:** publish it (see below) and open it once while online. When you see "Ready to use offline", you're set.
  - Android (Chrome): ⋮ menu → *Add to Home screen*.
  - iPhone (Safari): *Share* → *Add to Home Screen*.
  - Computer (Chrome or Edge): install icon in the address bar.

### A test session

1. **New session**, then type the app's name. It's the only required field.
2. Start the **timer** (▶, top bar) if you want to track how long the session takes.
3. **Tested flows:** tap a common one or add your own, and mark it Passed, Failed, Blocked or N/A.
4. **Bugs:** the **+ Add bug** button is available on every step. Start from a common bug and attach up to 4 screenshots.
5. Rate the **UX** with stars and mark **Meets / Does not meet** on the checklist.
6. Write your **conclusions** and pick a verdict.
7. **Generate report**, review the summary, choose PDF, Excel or both, and **Download**.

You can jump between steps and leave things blank; the preview tells you what's missing. Everything saves automatically.

Keyboard shortcuts inside a session: `Alt+N` adds a bug, `Alt+G` opens the report.

## Publishing it for free

**Netlify (fastest):** go to <https://app.netlify.com/drop> and drag in the whole folder.

**GitHub Pages:**
1. Push all the files, including the `icons` folder, to a repository.
2. Go to *Settings → Pages*, choose *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. A couple of minutes later it's live at `https://your-username.github.io/your-repository/`.

Published changes show up the second time the app is opened: the first launch downloads them in the background.

## Files

| File | What it does |
|---|---|
| `index.html` | Base structure and dialogs |
| `styles.css` | Design, light/dark mode and responsive layout |
| `app.js` | Form, autosave (IndexedDB), recovery and navigation |
| `reports.js` | Metrics and PDF/Excel generation |
| `i18n.js` | English and Spanish text, plus quick flow and bug templates |
| `sw.js` | Service worker for offline use |
| `manifest.json`, `icons/` | Installing as an app |

## Your data

- Everything is stored only in that device's browser. Clearing the site's data deletes it, so export important sessions as JSON.
- JSON export/import also moves a session from your phone to your laptop.

## Known limits

- The PDF uses standard fonts: it covers English, Spanish and other Western European languages. Emoji are dropped and other scripts (Arabic, Chinese, Cyrillic) become "?". The Excel file keeps them.
- Screenshots are embedded in the PDF; the Excel file only lists how many there are.
- iPhone HEIC photos may not open outside Safari. Use PNG or JPG.
