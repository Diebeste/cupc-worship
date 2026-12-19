# CUPC Worship — team setup (Firebase)

The live app at https://diebeste.github.io/cupc-worship/ is connected to the **CUPC Worship** Firebase project (`cupc-worship`, Spark free plan — never pauses due to inactivity). The public Firebase Web SDK config is built into [`src/data/firebase-config.js`](src/data/firebase-config.js), and access control is enforced server-side by [`firestore.rules`](firestore.rules).

## How teammates join (no email required)

1. Open the app (or tap the **Share link** copied from Admin **Team view**): `https://diebeste.github.io/cupc-worship/#/settings?join=CUPC-ALABANZA`
2. Enter **Your name** and code **`CUPC-ALABANZA`**, then tap **Join team**.
3. The device signs in anonymously with Firebase Auth and stays logged in.

## How Admins sign in

1. Open **Settings**.
2. Enter **Your name** and login code **`CUPC-Leader`**, then tap **Join team**.
3. You'll see **Logged in · Admin** and **Team view**, where you can:
   - Copy the **Share link** to send to teammates
   - View **Current members** and their login/activity status
   - Change any member's role (**Viewer**, **Editor**, or **Admin**) or remove them
   - Toggle **Allow viewers to build services** (enabled by default so teammates taking turns leading can build/edit services without changing the song library)

## Roles

| Role | What they can do |
| --- | --- |
| **Admin** | Full access: manage team members & roles, toggle viewer service building, edit songs, schedule, and services |
| **Editor** | Create, edit, and delete songs, schedule notes, and services |
| **Viewer** (default) | View songs, services, schedule, stage view, transpose, and exports; can also build/edit services (and delete services they created) when **Allow viewers to build services** is enabled |

## Deploying Firestore rules or Auth changes

```bash
npx -y firebase-tools@latest deploy --only firestore --project cupc-worship
npx -y firebase-tools@latest deploy --only auth --project cupc-worship
```
