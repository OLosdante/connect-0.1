# Deploy Connect on Cloudflare

The site is served by Cloudflare Pages. The `/api/jobs` endpoint is a Pages Function, and job listings are stored in Cloudflare D1. Published jobs are readable publicly; creating, editing, and deleting listings requires the administrator password.

## Create and configure D1

1. Install Node.js, then create a Cloudflare D1 database:

   ```sh
   npx wrangler d1 create connect-jobs
   ```

2. Copy the `database_id` from Wrangler's output into `wrangler.toml`, replacing `REPLACE_WITH_D1_DATABASE_ID`.
3. Apply the initial schema to the remote database:

   ```sh
   npx wrangler d1 migrations apply connect-jobs --remote
   ```

## Deploy the site and API

1. Create a Pages project in the Cloudflare dashboard and connect the Git repository. For CLI deployment, create the project with:

   ```sh
   npx wrangler pages project create connect-job-listings --production-branch main
   ```

2. Set the project root to the repository root, leave the build command empty, and set the build output directory to `.`. Cloudflare detects the `functions/` directory and deploys the `/api/jobs` function alongside the static pages.
3. In the Pages project's **Settings → Functions → D1 database bindings**, add a binding named `DB` pointing to the `connect-jobs` database. Configure this for both production and preview environments if you use previews.
4. Add these secrets to the Pages project under **Settings → Variables and Secrets**:
   - `JOBS_ADMIN_PASSWORD`: a strong password of at least 16 characters.
   - `JOBS_SESSION_SECRET`: a randomly generated secret of at least 32 characters. Generate one locally with Node.js:

     ```sh
     node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
     ```

   Keep both values private; do not put them in website JavaScript or commit them to the project. Set them for production and preview as needed, then redeploy.
5. Deploy from the connected Git repository. If using the CLI, create the Pages project first and then run:

   ```sh
   npx wrangler pages deploy . --project-name=connect-job-listings
   ```

6. Open `/admin.html` on the Cloudflare Pages site, sign in, and add jobs. Open `/jobs.html` to verify published listings.

The administrator session is an HTTP-only secure cookie and expires after eight hours. If either secret changes, sign in again. The jobs API only returns published listings to public requests; administrator requests require a valid session.

## Move existing job listings from Netlify

Netlify Blobs data is not copied automatically. Before shutting down the old Netlify deployment, sign in to its `/admin.html` page and run this in the browser developer console to download all listings:

```js
fetch("/api/jobs?admin=1").then((response) => response.json()).then((data) => {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    link.download = "jobs-export.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
});
```

Keep the export private. From the project root, convert it to SQL and import it into D1:

```sh
node scripts/convert-jobs-export.mjs jobs-export.json
npx wrangler d1 execute connect-jobs --remote --file=jobs-import.sql
```

The import preserves job IDs, publication status, and creation dates. It updates a D1 row if the same ID already exists.

## Local development

Set `JOBS_ADMIN_PASSWORD` and `JOBS_SESSION_SECRET` in a local `.dev.vars` file (ignored by Git), apply the migration locally, then run:

```sh
npx wrangler d1 migrations apply connect-jobs --local
npx wrangler pages dev .
```
