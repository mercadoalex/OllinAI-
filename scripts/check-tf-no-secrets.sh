#!/usr/bin/env bash
# F1.4: offline guard for Terraform/OpenTofu IAM hygiene (grep only).
# Fails (exit 1) if infra/terraform contains:
#   - aws_iam_access_key resources
#   - outputs that reference secret-like attributes (.secret, .private_key, password, token)
#   - Resource = "*" in HCL (use scoped ARNs)
#   - dynamodb:Scan outside the retention_archiver allowlist
# If `terraform output -json` / `tofu output -json` works (state available), it also
# fails when output names look like credentials.
# Usage: bash scripts/check-tf-no-secrets.sh [dir]   (default: infra/terraform)

set -u
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
DIR="${1:-$ROOT/infra/terraform}"
FAIL=0

report() {
  echo "FAIL: $1"
  echo "$2" | sed 's/^/    /'
  FAIL=1
}

mapfile -t FILES < <(find "$DIR" -name '*.tf' -not -path '*/.terraform/*' | sort)
if [ "${#FILES[@]}" -eq 0 ]; then
  echo "No .tf files found in $DIR"
  exit 1
fi

# 1. Long-lived access keys
hits=$(grep -nE '^\s*resource\s+"aws_iam_access_key"' "${FILES[@]}" || true)
[ -n "$hits" ] && report "aws_iam_access_key resource found (ADR 0003: no long-lived cloud keys)" "$hits"

# 2. Secret-bearing outputs: inspect the value line of every output block
hits=$(awk '
  FNR == 1 { inout = 0 }
  /^[[:space:]]*output[[:space:]]+"/ { inout = 1; name = $0 }
  inout && /^[[:space:]]*value[[:space:]]*=/ &&
    /(\.secret|\.private_key|password|token)/ { print FILENAME ":" FNR ": " $0 }
  inout && /^}/ { inout = 0 }
' "${FILES[@]}" || true)
[ -n "$hits" ] && report "output references a secret-like attribute" "$hits"

hits=$(grep -nEi '^\s*output\s+"[^"]*(secret|password|private_key|access_key)[^"]*"' "${FILES[@]}" || true)
[ -n "$hits" ] && report "output name looks like a credential" "$hits"

# 3. Wildcard resources
hits=$(grep -nE 'Resource\s*=\s*(\[\s*)?"\*"' "${FILES[@]}" || true)
[ -n "$hits" ] && report 'Resource = "*" found' "$hits"

# A bare "*" element on its own line (multi-line lists)
hits=$(grep -nE '^\s*"\*",?\s*$' "${FILES[@]}" || true)
[ -n "$hits" ] && report 'bare "*" list element found' "$hits"

# 4. dynamodb:Scan only in the retention_archiver policy
hits=$(awk '
  FNR == 1 { current = "" }
  /^[[:space:]]*resource[[:space:]]+"aws_iam_(role_policy|policy|user_policy)"/ { current = $3 }
  /^[[:space:]]*#/ { next }
  /dynamodb:Scan/ && current != "\"retention_archiver\"" { print FILENAME ":" FNR ": " $0 }
' "${FILES[@]}" || true)
[ -n "$hits" ] && report "dynamodb:Scan outside the retention_archiver allowlist" "$hits"

hits=$(grep -nE 'dynamodb:\*|"\*:\*"|Action\s*=\s*"\*"' "${FILES[@]}" || true)
[ -n "$hits" ] && report "wildcard IAM action found" "$hits"

# 5. Principal "*"
hits=$(grep -nE 'Principal\s*=\s*"\*"|AWS\s*=\s*"\*"' "${FILES[@]}" || true)
[ -n "$hits" ] && report 'Principal "*" found' "$hits"

# 6. Deployed outputs (only when state is reachable)
for bin in tofu terraform; do
  if command -v "$bin" >/dev/null 2>&1 && [ -d "$DIR/.terraform" ]; then
    out=$("$bin" -chdir="$DIR" output -json 2>/dev/null || true)
    if [ -n "$out" ] && [ "$out" != "{}" ]; then
      hits=$(echo "$out" | grep -Eio '"[a-z0-9_]*(secret|password|private_key|access_key)[a-z0-9_]*"\s*:' || true)
      [ -n "$hits" ] && report "$bin output -json has credential-like keys" "$hits"
    fi
    break
  fi
done

if [ "$FAIL" -eq 0 ]; then
  echo "OK: no secrets or wildcard IAM findings in $DIR"
fi
exit "$FAIL"
