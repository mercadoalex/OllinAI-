# Deployment Guide — OllinAI

## Overview

OllinAI uses a split deployment:
- **Vercel** → Frontend (dashboard), API routes (webhooks, settings, data export)
- **AWS** → Backend processing (Lambdas for correlation, risk scoring, DORA, ML, telemetry)

---

## 1. Vercel Deployment (Frontend + API Routes)

### First-Time Setup

1. **Install Vercel CLI** (optional, for local preview):
   ```bash
   npm i -g vercel
   ```

2. **Connect repository to Vercel:**
   - Go to [vercel.com/new](https://vercel.com/new)
   - Import the GitHub repository
   - Framework: Next.js (auto-detected)
   - Root directory: `.` (project root)
   - Build command: `npm run build`
   - Output directory: `.next`

3. **Configure environment variables** in Vercel dashboard → Settings → Environment Variables:

   | Variable | Value | Required |
   |----------|-------|:--------:|
   | `NEXTAUTH_SECRET` | Random 32+ char secret (`openssl rand -base64 32`) | ✅ |
   | `INTEGRATION_SECRET_ENCRYPTION_KEY` | 32 random bytes as 64 hex characters (`openssl rand -hex 32`). Encrypts integration signing secrets at rest. Keep it out of the database and back it up separately: losing it makes encrypted secrets unreadable. | ✅ |
   | `NEXTAUTH_URL` | `https://app.ollinai.com` (your domain) | ✅ |
   | `AWS_REGION` | `us-east-1` | ✅ |
   | `AWS_ACCESS_KEY_ID` | IAM user credentials for DynamoDB/SQS | ✅ |
   | `AWS_SECRET_ACCESS_KEY` | IAM user secret key | ✅ |
   | `KV_REST_API_URL` | Vercel KV Redis URL (for rate limiting) | ⬜ |
   | `KV_REST_API_TOKEN` | Vercel KV token | ⬜ |
   | `USE_DAX` | `true` (if DAX cluster is provisioned) | ⬜ |
   | `DAX_ENDPOINT` | DAX cluster endpoint | ⬜ |

4. **Add Vercel KV** (for rate limiting):
   - Vercel dashboard → Storage → Create KV Database
   - Environment variables are auto-injected

5. **Custom domain** (optional):
   - Vercel dashboard → Settings → Domains → Add `app.ollinai.com`

### Deployment Flow

```
Push to main → Vercel builds → Preview URL generated → Promoted to production
Push to PR branch → Preview deployment created (unique URL per PR)
```

Every push to `main` auto-deploys. No manual steps needed after initial setup.

### Local Preview

```bash
# Link to Vercel project (first time only)
vercel link

# Pull environment variables
vercel env pull .env.local

# Run production build locally
vercel build
vercel dev
```

---

## 2. AWS Deployment (Lambdas + Infrastructure)

### Prerequisites

- Terraform >= 1.5.0 installed
- AWS CLI configured (`aws configure`)
- S3 bucket for Terraform state: `ollinai-terraform-state`
- DynamoDB table for state locking: `ollinai-terraform-locks`

### Initial Infrastructure Provisioning

```bash
cd infra/terraform

# Copy example vars and customize
cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars with your values

# Initialize Terraform
terraform init

# Plan changes
terraform plan -out=tfplan

# Apply infrastructure
terraform apply tfplan
```

### Lambda Deployment

Lambda function code is deployed separately from infrastructure. Use a CI/CD pipeline or manual deployment:

```bash
# Build Lambda packages
cd src/lambdas/correlator
npm run build:lambda  # (add this script to package.json)
zip -r ../../../infra/terraform/correlator.zip .

# Deploy via Terraform or direct update
aws lambda update-function-code \
  --function-name ollinai-correlator \
  --zip-file fileb://correlator.zip
```

For production, use GitHub Actions (see CI/CD section below).

---

## 3. CI/CD Pipeline (GitHub Actions)

Create `.github/workflows/deploy.yml`:

```yaml
name: Deploy OllinAI

on:
  push:
    branches: [main]

jobs:
  # ─── Tests ──────────────────────────────────────────────────────────────
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'
      - run: npm ci
      - run: npm test

  # ─── Vercel Deploy (automatic via Vercel Git Integration) ───────────────
  # No action needed — Vercel deploys automatically on push to main.
  # This job just gates it behind passing tests.

  # ─── AWS Lambda Deploy ─────────────────────────────────────────────────
  deploy-lambdas:
    needs: test
    runs-on: ubuntu-latest
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: '20'
          cache: 'npm'

      - run: npm ci

      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ secrets.AWS_ACCOUNT_ID }}:role/ollinai-deploy
          aws-region: us-east-1

      - name: Package and deploy Lambdas
        run: |
          # Build all Lambda handlers
          npx esbuild src/lambdas/correlator/handler.ts --bundle --platform=node --target=node20 --outfile=dist/correlator/handler.js
          npx esbuild src/lambdas/risk-scorer/handler.ts --bundle --platform=node --target=node20 --outfile=dist/risk-scorer/handler.js
          npx esbuild src/lambdas/dora-computer/handler.ts --bundle --platform=node --target=node20 --outfile=dist/dora-computer/handler.js
          npx esbuild src/lambdas/recommendation-engine/handler.ts --bundle --platform=node --target=node20 --outfile=dist/recommendation-engine/handler.js
          npx esbuild src/lambdas/telemetry-processor/handler.ts --bundle --platform=node --target=node20 --outfile=dist/telemetry-processor/handler.js
          npx esbuild src/lambdas/retention-archiver/handler.ts --bundle --platform=node --target=node20 --outfile=dist/retention-archiver/handler.js
          npx esbuild src/lambdas/ml-inference/handler.ts --bundle --platform=node --target=node20 --outfile=dist/ml-inference/handler.js
          npx esbuild src/lambdas/ml-training/handler.ts --bundle --platform=node --target=node20 --outfile=dist/ml-training/handler.js
          npx esbuild src/lambdas/remediation/handler.ts --bundle --platform=node --target=node20 --outfile=dist/remediation/handler.js
          npx esbuild src/lambdas/rule-publisher/handler.ts --bundle --platform=node --target=node20 --outfile=dist/rule-publisher/handler.js
          npx esbuild src/lambdas/residency-processor/handler.ts --bundle --platform=node --target=node20 --outfile=dist/residency-processor/handler.js

          # Zip and deploy each
          for lambda in correlator risk-scorer dora-computer recommendation-engine telemetry-processor retention-archiver ml-inference ml-training remediation rule-publisher residency-processor; do
            cd dist/$lambda
            zip -r ../../$lambda.zip .
            cd ../..
            aws lambda update-function-code \
              --function-name ollinai-$lambda \
              --zip-file fileb://$lambda.zip
          done

  # ─── Terraform (infra changes only) ────────────────────────────────────
  deploy-infra:
    needs: test
    runs-on: ubuntu-latest
    if: contains(github.event.head_commit.message, '[infra]')
    permissions:
      id-token: write
      contents: read
    steps:
      - uses: actions/checkout@v4

      - uses: aws-actions/configure-aws-credentials@v4
        with:
          role-to-assume: arn:aws:iam::${{ secrets.AWS_ACCOUNT_ID }}:role/ollinai-deploy
          aws-region: us-east-1

      - uses: hashicorp/setup-terraform@v3
        with:
          terraform_version: 1.7.0

      - name: Terraform Apply
        working-directory: infra/terraform
        run: |
          terraform init
          terraform plan -out=tfplan
          terraform apply -auto-approve tfplan
```

---

## 4. Environment-Specific Configuration

### Development
```bash
# .env.local (auto-loaded by Next.js in dev)
NEXTAUTH_SECRET=dev-secret-for-local-only
NEXTAUTH_URL=http://localhost:3000
AWS_REGION=us-east-1
DYNAMODB_ENDPOINT=http://localhost:8000  # DynamoDB Local
SQS_ENDPOINT=http://localhost:4566       # LocalStack
```

### Staging
- Vercel preview deployments (automatic per PR)
- Separate AWS account or prefixed resources (`ollinai-staging-*`)

### Production
- Vercel production deployment (auto on push to `main`)
- Production AWS account with Terraform-managed resources
- Vercel KV enabled for rate limiting
- DAX cluster enabled for read acceleration

---

## 4b. Integration secrets and collector authentication

### Encryption key (required)

Integration signing secrets are encrypted with AES-256-GCM before they are stored.
Set `INTEGRATION_SECRET_ENCRYPTION_KEY` in every environment that runs the API:

```bash
openssl rand -hex 32
```

- Without the key, creating or rotating an integration returns `503` and stores nothing.
- An integration whose secret is encrypted cannot be verified without the key (requests get `503`).
- Rotating the key itself is not automated. To change it, decrypt and re-encrypt every integration or rotate each integration's secret after switching.

### Migrating existing integrations

Integrations created before this change store the plaintext secret in `secretKeyHash`.
They keep working, but the plaintext stays in the database until you migrate:

```bash
scripts/dynamodb-backup.sh                                   # back up first
INTEGRATION_SECRET_ENCRYPTION_KEY=<key> npx tsx scripts/migrate-integration-secrets.ts          # dry run
INTEGRATION_SECRET_ENCRYPTION_KEY=<key> npx tsx scripts/migrate-integration-secrets.ts --apply  # write
```

Set the same key in the application environment before or at the same time as `--apply`.
Signing secrets do not change, so CI pipelines and agents need no update.
Backups taken before the migration still contain plaintext secrets: rotate those integrations if the backups were exposed.

### Collector (agent) requests

`POST /api/collector/telemetry` requires a signed request. Unsigned requests, and the previous
`Authorization: Bearer <tenant>.<anything>` format, are rejected.

| Header | Value |
|---|---|
| `X-OllinAI-Integration` | `{tenantId}:{integrationId}` |
| `X-OllinAI-Timestamp` | Current unix time in seconds. Must be within 5 minutes of server time. |
| `X-OllinAI-Signature` | Hex `HMAC-SHA256(secret, "<timestamp>.<raw request body>")` |

```bash
BODY='{"telemetry_batch":{...}}'
TS=$(date +%s)
SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$SECRET" | awk '{print $NF}')
curl -X POST https://<host>/api/collector/telemetry \
  -H "X-OllinAI-Integration: $TENANT:$INTEGRATION" \
  -H "X-OllinAI-Timestamp: $TS" \
  -H "X-OllinAI-Signature: $SIG" \
  -H "Content-Type: application/json" -d "$BODY"
```

The tenant is taken from the verified integration. `telemetry_batch.tenant_id` must match it.
A captured request can be replayed for up to five minutes. Batch ids are not de-duplicated yet.

## 5. eBPF Agent Distribution

The Rust agent is distributed separately:

```bash
# Build and push container image
cd agent
docker build -f Dockerfile.agent -t ollinai-agent:latest .
docker tag ollinai-agent:latest $ECR_REPO_URL:latest
docker push $ECR_REPO_URL:latest

# Or download static binary (for VM-based runners)
# Distributed via GitHub Releases or S3 bucket
```

---

## 4c. Feature status and stub routes

Not every API route is backed by a real implementation yet. Status of the routes that were previously stubs:

| Route | Status | Notes |
|-------|--------|-------|
| `/api/rules` | ⚪ | Not implemented. Returns 501. Returned hardcoded baseline rules, no persistence. |
| `/api/rules/bundles` | ⚪ | Not implemented. Returns 501. Returned fake OCI digests. |
| `/api/predictions` | ⚪ | Not implemented. Returns 501. Returned fabricated scores. `/api/metrics/predictions` is a separate, working route. |
| `/api/settings/residency` | ⚪ | Not implemented. Returns 501. Connectivity validation was simulated and never touched S3. |
| `/api/gates/deploy` | 🟡 | Real evaluation, now authenticated (`deployment_event:create`). Scores are supplied by the caller and are not yet derived server-side. |

Legend: 🟢 works, 🟡 partial, ⚪ not implemented or disabled.

### `OLLINAI_ENABLE_STUB_ROUTES` (development only)

The four disabled routes return HTTP 501 with `{"error": "not_implemented", ...}` by default. For local development you can re-enable the simulated behaviour with a comma-separated list of route names, or `all`:

```bash
OLLINAI_ENABLE_STUB_ROUTES=rules,bundles,predictions,residency   # or: all
```

- The flag is ignored when `NODE_ENV=production` or `VERCEL_ENV=production`. Those routes always return 501 there.
- Enabled routes still require an authenticated session with the matching permission.
- Enabled responses carry the header `X-OllinAI-Stub: true` and a `simulated: true` field. The data is not real.
- Do not set this variable in staging or production environments.

---

## 6. Post-Deployment Verification

```bash
# Check health endpoint
curl https://app.ollinai.com/health

# Verify webhook ingestion
curl -X POST https://app.ollinai.com/api/webhooks/deployments \
  -H "Content-Type: application/json" \
  -H "X-OllinAI-Signature: $(echo -n $PAYLOAD | openssl dgst -sha256 -hmac $SECRET)" \
  -H "X-OllinAI-Integration: $TENANT:$INTEGRATION" \
  -d '{"commitShas":["abc123"],"author":"test","services":["test-svc"],"deploymentTimestamp":"2024-01-01T00:00:00Z","environment":"test"}'

# Check dashboard loads
open https://app.ollinai.com/dashboard
```

---

## Troubleshooting

| Issue | Solution |
|-------|----------|
| Vercel build fails | Check `next.config.js` serverComponentsExternalPackages includes AWS SDK |
| Lambda timeout | Increase `timeout` in `lambda.tf` or check DynamoDB access |
| CORS errors | Vercel handles CORS automatically for same-origin; for cross-origin, configure in `vercel.json` headers |
| DynamoDB access denied | Verify IAM credentials have correct table permissions |
| Rate limiter not working | Enable Vercel KV and set `KV_REST_API_URL` env var |
| Health check returns 404 | Verify `/api/health/route.ts` exists and `vercel.json` rewrite is correct |
