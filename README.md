# Genius Event Planner

A shared planning board for Genius Premium Tuition events: what is being organised, who is doing it, what it may cost, what still needs sign-off, and when each thing is due.

Live site: https://zakkattakk2k2.github.io/genius-event-planner/

## How it works

- **Sign-in** is Google, restricted to `@geniuspremium.com` accounts.
- **Owners** see and approve everything and can create events. The first person to sign in becomes the owner and can add others under People.
- **Main organisers** run one event: they add the things to organise, set leads, budgets, deadlines and who can see what.
- **Team leads** manage their own team's tasks and list, and send the list for approval when sign-off is required.
- **Helpers** see what they have been given access to and update their own tasks.
- **Restricted parts** (theme, budget, individual teams) show as "Restricted" to people without access. The content itself is never sent to their browser; this is enforced in `firestore.rules`.

## Layout

| Path | What it is |
| --- | --- |
| `index.html`, `css/`, `js/` | The site. Plain HTML, CSS and JavaScript, no build step. |
| `firestore.rules` | Who may read and write what. Deploy with `firebase deploy --only firestore`. |
| `apps-script/` | The daily digest email, run by Google Apps Script. |
| `scripts/dev-server.js` | Local test server: `node scripts/dev-server.js`, then open `http://localhost:5173/?emu=1` with the Firebase emulators running. |

The site is published by GitHub Pages from the `main` branch. Pushing to `main` updates it.
