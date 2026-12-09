#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

project="${1:-}"
region="${2:-asia-south1}"
service=campusclaim
account=campusclaim-runtime
email="${account}@${project}.iam.gserviceaccount.com"
secret=campusclaim-session-key

if [[ -z "$project" ]]; then
  echo "Usage: bash deploy.sh GOOGLE_CLOUD_PROJECT_ID [CLOUD_RUN_REGION]" >&2
  exit 2
fi
if ! command -v gcloud >/dev/null; then
  echo "Run this script in Google Cloud Shell or install and sign in to Google Cloud CLI." >&2
  exit 2
fi

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com firestore.googleapis.com aiplatform.googleapis.com secretmanager.googleapis.com --project "$project"
if ! gcloud firestore databases describe --database='(default)' --project "$project" >/dev/null; then
  echo 'Create the default Firestore Native database in your Google Cloud project, then rerun this script.' >&2
  exit 1
fi
if ! gcloud iam service-accounts describe "$email" --project "$project" >/dev/null 2>&1; then
  gcloud iam service-accounts create "$account" --project "$project" --display-name='CampusClaim Cloud Run runtime'
fi

for role in roles/datastore.user roles/aiplatform.user; do
  gcloud projects add-iam-policy-binding "$project" --member="serviceAccount:$email" --role="$role" --condition=None --quiet >/dev/null
done

if ! gcloud secrets describe "$secret" --project "$project" >/dev/null 2>&1; then
  openssl rand -hex 32 | tr -d '\n' | gcloud secrets create "$secret" --project "$project" --replication-policy=automatic --data-file=-
fi

gcloud secrets add-iam-policy-binding "$secret" --project "$project" --member="serviceAccount:$email" --role=roles/secretmanager.secretAccessor --quiet >/dev/null
gcloud run deploy "$service" --source . --project "$project" --region "$region" \
  --service-account "$email" --allow-unauthenticated --max-instances 3 --cpu-boost \
  --set-env-vars "CAMPUSCLAIM_GCP_PROJECT=$project,VERTEX_LOCATION=global" \
  --set-secrets "SESSION_SECRET=$secret:latest"

url="$(gcloud run services describe "$service" --project "$project" --region "$region" --format='value(status.url)')"
printf '\nPublic submission URL: %s\n' "$url"
curl --fail --silent --show-error --max-time 60 "$url/healthz"
printf '\n'
