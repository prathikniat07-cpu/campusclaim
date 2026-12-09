# CampusClaim

CampusClaim implements **The Lost & Found Detective** challenge for PromptWars × NIAT Aurora. It matches campus reports using photos, descriptions, item times and locations, then verifies a claimant and confirms item handover.

## Open in Antigravity

Open the `hacktoskill` folder as a workspace. Run the following in its terminal with Node.js 22 or later.

```sh
npm ci
npm run build
npm test
npm start
```

Open the app on port 3000. Local reports and session keys stay in the ignored `.data/` directory. To enable Gemini locally, copy `.env.example` to `.env` and set `GEMINI_API_KEY`. Vertex AI and Firestore use Application Default Credentials when `CAMPUSCLAIM_GCP_PROJECT` is configured. Without credentials or when Gemini is unavailable, the app labels results **Local signals**.

## Browser smoke tests

Run `npx playwright install chromium` once, then `npm run test:e2e`. Set `CHROMIUM_PATH` to use an installed Chromium. The suite launches a disposable local app unless `CAMPUSCLAIM_URL` is set, in which case it exercises the deployed app using an isolated demo session.

Request validation is in `lib/http.js`, matching orchestration is in `lib/scan.js`, and UI rendering and motion are in `public/components.js` and `public/motion.js`. Local state defaults to `.data/`. Production storage and credentials are configured through the host.

## Automated evaluation

Run `npm run build`, `npm test`, and `npm audit --omit=dev` from a clean install. To verify a public deployment without a browser install, run `npm run test:deployment -- https://YOUR-APP --require-gemini`. The command exercises an isolated demo case, asserts the model and recovery outcomes, and prints structured JSON.

| Criterion | Evidence |
| --- | --- |
| Code quality | [Request policies](lib/http.js), [matching workflow](lib/scan.js), [recovery rules](lib/pickup.js), [review components](public/review.js) |
| Security | [API tests](test/workflow.test.js) cover upload validation, private photos, clue verification, expiry, and replay. Signed browser sessions isolate claims. |
| Efficiency | [Matching](matching.js) scores each shortlist candidate once and [scan orchestration](lib/scan.js) limits each pass to three model comparisons and remembers rejected pairs privately. |
| Testing | [Labeled scoring cases](test/matching-accuracy.test.js), [API tests](test/workflow.test.js), [browser smoke and automated accessibility checks](test/browser-smoke.js), [public deployment verification](scripts/verify-deployment.js) |
| Accessibility | Semantic forms and dialogs, keyboard interaction, text labels for progress, responsive comparisons, and reduced-motion support. |
| Alignment | Reports are matched automatically, the inbox notifies the claimant, a private answer unlocks pickup, and a one-time code closes the handover. |
| Google services | Gemini scores photo and description evidence. [Cloud Run deployment](deploy.sh) provisions access to Firestore, Vertex AI, and Secret Manager in a configured Google Cloud project. |

Match scores are ranking estimates. The labeled tests check expected ordering and the suggestion threshold, including ambiguous lookalikes.

## One-minute demo

1. Open **Run demo** and select **Start fresh demo**. This submits a sample lost backpack report to the real matcher against two similar found reports.
2. Select **Compare candidates**. Compare the location, timing, item evidence and ranking scores. Open the Central Library result.
3. Enter `silver coin`. Show that pickup details stay locked. Then enter `red astronaut keychain`.
4. Show the unlocked **Library Reception** and pickup code. Enter that code under **Simulate staff handover** to close the item.
5. Open **Inbox** or **Overview** to show the recovered status.

To test the live flow, open two separate browser profiles, switch both to **Live workspace** using the sidebar, and submit a lost item in one and a similar found item in the other. The finder sets a private question and staffed pickup point. The claimant answers from their match inbox and shows the code to the finder. Confirm it in the finder profile to close both reports.

## Deploy on Cloud Run

Use a billing-enabled Google Cloud project with a default **Firestore Native** database. Open a signed-in Google Cloud Shell or use a local Google Cloud CLI session. Run from this folder with a project administrator or another identity authorized to enable APIs, configure the runtime service account, and build and deploy a public Cloud Run service.

```sh
bash deploy.sh YOUR_PROJECT_ID
```

The script configures the service account for Firestore and Vertex AI, creates a Secret Manager session key if necessary, and deploys from the Dockerfile. The Cloud Build service account may require `roles/run.builder` under your project's IAM setup. Keep the session key stable because existing browser sessions and private-answer hashes depend on it. The default region is Mumbai (`asia-south1`), and the Vertex AI model endpoint defaults to global.

Before submission, open the printed Cloud Run URL in a signed-out browser. Run the guided demo and check that **Match evidence** shows **Gemini**. `/healthz` reports whether a provider is configured. A match labeled **Local signals** means Gemini did not evaluate that pair.

## Deploy on Vercel

Import the GitHub repository as an Express project. In the Vercel project settings, connect the Git repository and use `main` as the production branch. Future pushes to `main` will deploy production.

For Vercel-native storage, connect a **private** Vercel Blob store to the project and set these production variables. Store credentials only in encrypted project settings.

| Variable | Value |
| --- | --- |
| `BLOB_READ_WRITE_TOKEN` | Set by the private Blob store connection |
| `SESSION_SECRET` | Random stable string of at least 32 bytes, unique to this deployment |
| `GEMINI_API_KEY` | Optional. Enables Gemini for image and text comparison. Without it, the app labels matches **Local signals**. |

To use Firestore instead of Blob, set `CAMPUSCLAIM_GCP_PROJECT` and `GOOGLE_CLOUD_CREDENTIALS_JSON` for a project with a default Firestore Native database. The service account needs `roles/datastore.user` and `roles/aiplatform.user`. Enable the Firestore and Vertex AI APIs in that project. Keep the signing secret stable because it protects ownership checks and browser sessions.

After deployment, check `/healthz` and run the guided demo on the public URL. Use the separate Cloud Run deployment for the official PromptWars submission.

## Implementation

- A new report shortlists opposite-type reports by category and timestamp, ranks candidates by local image, description, time and location signals, and enriches up to three pairs with Gemini. Saved match evidence powers the in-app inbox and keeps refreshes from rerunning inference.
- The server resizes and re-encodes photos. Gemini receives comparison fields and item photos. Ownership answers are stored as keyed hashes, and claim attempts are capped for each item per browser session. Server transactions reserve both reports together and accept only one claimant. The finder confirms a six-digit code before the reports close.
- Browser identity is maintained by a signed, HTTP-only cookie for the prototype. Live reports can be matched across profiles. Clearing browser data loses access to previously submitted reports, and demo mode remains isolated per browser profile. The Firestore adapter uses a bounded document per workspace and separate photo documents, sized for a campus hackathon prototype.
- Tests cover matching quality, malformed photos, private evidence, browser isolation, provider fallback, competing claims and code handover. The local tests use a fake Gemini provider for integration coverage. Live service verification requires project credentials.

## Submission checklist

- Public GitHub project on one branch, under 10 MB, with a repository link ending in `.git`.
- Public Cloud Run service, kept live through the winner announcement.
- Public LinkedIn post naming the challenge and explaining CampusClaim’s automated matching, private ownership verification and pickup flow.
- Use the first evaluation’s feedback for focused improvements. The latest scored attempt counts.
