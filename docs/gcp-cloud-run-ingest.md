# GCP Cloud Run Job Setup & Cutover Runbook ($0.00 Always-Free)

Runs `@cosmkiwi/nz-weather` 6-hourly GFS → Cloudflare R2 ingestion in **`us-central1`** on exact Cloud Scheduler wall-clock triggers (`15 5,11,17,23 * * *` UTC), reading NOAA's public GCS mirror (`storage.googleapis.com/global-forecast-system`) over plain HTTPS `206` Range with automatic S3 fallback.

---

## Always-Free Guardrails

| Resource | Configuration | Always-Free Tier |
| :--- | :--- | :--- |
| **Region** | `us-central1` | Eligible + same region as NOAA GCS |
| **Cloud Run Job** | `1 vCPU`, `1 GiB RAM`, `--task-timeout=600s`, `--max-retries=1` | 240,000 vCPU-s / 450,000 GiB-s / mo (~3% used) |
| **Artifact Registry** | Cleanup policy: keep last **2** images | 500 MB free |
| **Secret Manager** | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (2 secrets) | 6 active secret versions free |
| **Cloud Scheduler** | 1 job (`15 5,11,17,23 * * *` UTC) | 3 jobs free |

---

## 1. One-Time GCP Project Bootstrap

```bash
export PROJECT_ID="your-gcp-project-id"
export REGION="us-central1"
export REPO="nz-weather"
export IMAGE="${REGION}-docker.pkg.dev/${PROJECT_ID}/${REPO}/ingest:latest"

gcloud config set project "${PROJECT_ID}"
gcloud services enable \
  run.googleapis.com \
  cloudscheduler.googleapis.com \
  artifactregistry.googleapis.com \
  secretmanager.googleapis.com \
  cloudbuild.googleapis.com
```

### Artifact Registry + 2-Image Cleanup Policy (Prevents Storage Drift)

```bash
gcloud artifacts repositories create "${REPO}" \
  --repository-format=docker \
  --location="${REGION}" \
  --description="NZ Weather GFS ingest container"

cat <<'EOF' > /tmp/ar-cleanup.json
[
  {
    "name": "delete-old",
    "action": { "type": "Delete" },
    "condition": { "olderThan": "0s" }
  },
  {
    "name": "keep-last-2",
    "action": { "type": "Keep" },
    "mostRecentVersions": { "keepCount": 2 }
  }
]
EOF

gcloud artifacts repositories set-cleanup-policies "${REPO}" \
  --location="${REGION}" \
  --policy=/tmp/ar-cleanup.json
```

### Secret Manager (R2 Credentials + Runtime Accessor IAM)

```bash
printf '%s' "YOUR_R2_ACCESS_KEY_ID" | gcloud secrets create R2_ACCESS_KEY_ID --data-file=-
printf '%s' "YOUR_R2_SECRET_ACCESS_KEY" | gcloud secrets create R2_SECRET_ACCESS_KEY --data-file=-

# Grant Cloud Run Job's runtime service account access to both secrets
export PROJECT_NUMBER=$(gcloud projects describe "${PROJECT_ID}" --format='value(projectNumber)')
export RUNTIME_SA="${PROJECT_NUMBER}-compute@developer.gserviceaccount.com"

for SECRET in R2_ACCESS_KEY_ID R2_SECRET_ACCESS_KEY; do
  gcloud secrets add-iam-policy-binding "${SECRET}" \
    --member="serviceAccount:${RUNTIME_SA}" \
    --role="roles/secretmanager.secretAccessor"
done
```

---

## 2. Build & Push `linux/amd64` Container

Run from the repository root (either via Cloud Build or local Docker):

```bash
# Option A: Cloud Build (no local Docker required)
gcloud builds submit \
  --region="${REGION}" \
  --config=deploy/gcp/cloudbuild.yaml \
  --substitutions="_IMAGE=${IMAGE}" .

# Option B: Local Docker
docker build --platform linux/amd64 -f deploy/gcp/Dockerfile -t "${IMAGE}" .
gcloud auth configure-docker "${REGION}-docker.pkg.dev"
docker push "${IMAGE}"
```

---

## 3. Create Cloud Run Job & Cloud Scheduler

```bash
export CLOUDFLARE_ACCOUNT_ID="your-cloudflare-account-id"
export R2_BUCKET="nz-weather-data"

# Dedicated invoker service account for Cloud Scheduler
gcloud iam service-accounts create nz-weather-scheduler \
  --display-name="NZ Weather Cloud Scheduler Invoker"

export SCHEDULER_SA="nz-weather-scheduler@${PROJECT_ID}.iam.gserviceaccount.com"

# Create the Cloud Run Job (1 vCPU, 1 GiB, 600s timeout, max 1 retry)
gcloud run jobs create nz-weather-ingest \
  --region="${REGION}" \
  --image="${IMAGE}" \
  --cpu=1 \
  --memory=1Gi \
  --task-timeout=600s \
  --max-retries=1 \
  --set-env-vars="CLOUDFLARE_ACCOUNT_ID=${CLOUDFLARE_ACCOUNT_ID},R2_BUCKET=${R2_BUCKET},GFS_SOURCE=auto,INGEST_MAX_HOUR=240,RETAIN_RUNS=4" \
  --set-secrets="R2_ACCESS_KEY_ID=R2_ACCESS_KEY_ID:latest,R2_SECRET_ACCESS_KEY=R2_SECRET_ACCESS_KEY:latest"

# Grant Scheduler SA permission to execute only this job
gcloud run jobs add-iam-policy-binding nz-weather-ingest \
  --region="${REGION}" \
  --member="serviceAccount:${SCHEDULER_SA}" \
  --role="roles/run.invoker"

# Schedule 6-hourly at :15 past 05, 11, 17, 23 UTC (+5h15m after NOAA cycle init)
gcloud scheduler jobs create http nz-weather-ingest-6h \
  --location="${REGION}" \
  --schedule="15 5,11,17,23 * * *" \
  --time-zone="Etc/UTC" \
  --uri="https://${REGION}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${PROJECT_ID}/jobs/nz-weather-ingest:run" \
  --http-method=POST \
  --oauth-service-account-email="${SCHEDULER_SA}"
```

---

## 4. Safe Cutover Checklist

1. **Run one manual execution** and watch logs:
   ```bash
   gcloud run jobs execute nz-weather-ingest --region="${REGION}" --wait
   ```
2. **Verify live R2 manifests & deep health endpoint:**
   ```bash
   curl -s "https://cosm.kiwi/nz-weather/health?deep=1" | jq .
   ```
   Confirm `"ok": true`, `"anyStale": false`, and fresh `runId` across all 5 regions (`nz`, `au-east`, `au-west`, `sw-pacific`, `oceania`).
3. **Disable GitHub Actions cron** once Cloud Scheduler has completed 1–2 clean runs:
   - Comment out `schedule:` in `.github/workflows/ingest-gfs.yml`, keeping `workflow_dispatch:` enabled as an instant manual backup.
