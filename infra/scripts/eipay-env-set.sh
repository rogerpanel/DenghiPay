#!/usr/bin/env bash
# Sets values in eipay.env on the server without replacing the file.
#
# eipay.env holds keys the deploy script generated once (ENCRYPTION_KEY among
# them: a new one makes saved recipients unreadable). Copying a fresh file over
# it from a PC loses them, so new values are merged in instead.
#
#   infra/scripts/eipay-env-set.sh SMILE_IDENTITY_PARTNER_ID OPERATOR_ADDRESS
#       asks for each value in turn; what is typed for a key or secret is
#       not shown.
#
#   infra/scripts/eipay-env-set.sh --from /home/deploy/smile.env
#       takes KEY=value lines from a file copied up with scp (the Hetzner
#       console garbles long strings, so a key is better sent this way), then
#       deletes that file.
#
# Run as root, then deploy: infra/scripts/server-deploy.sh
set -euo pipefail
START_DIR="$PWD"
cd "$(dirname "$0")/../.."

ENV_FILE="${EIPAY_ENV_FILE:-$(cd .. && pwd)/eipay.env}"
[ -f "$ENV_FILE" ] || { echo "✗ no $ENV_FILE" >&2; exit 1; }

# Written by the deploy script itself; a value typed here would be overwritten
# or, for the last three, would break what is already stored.
is_reserved() {
  case "$1" in
    APP_URL|NEXT_PUBLIC_APP_URL|SMILE_ID_CALLBACK_URL|PRIVY_JWKS_URL|\
    INTERNAL_API_KEY|ENCRYPTION_KEY|INJECTED_SESSION_SECRET) return 0 ;;
    *) return 1 ;;
  esac
}

declare -a keys=() values=()
add() {
  local k="$1" v="$2"
  [[ "$k" =~ ^[A-Z][A-Z0-9_]*$ ]] || { echo "✗ not a setting name: $k" >&2; exit 1; }
  is_reserved "$k" && { echo "✗ $k is set by the deploy script; it is not changed here" >&2; exit 1; }
  [ -n "$v" ] || { echo "✗ no value given for $k; nothing was changed" >&2; exit 1; }
  keys+=("$k"); values+=("$v")
}

if [ "${1:-}" = "--from" ]; then
  src="${2:?usage: eipay-env-set.sh --from FILE}"
  case "$src" in /*) ;; *) src="$START_DIR/$src" ;; esac
  [ -f "$src" ] || { echo "✗ no file $src" >&2; exit 1; }
  # Notepad's line endings and byte-order mark are removed; blank lines and
  # comments are skipped.
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"; line="${line#$'\xef\xbb\xbf'}"
    case "$line" in ""|\#*) continue ;; esac
    [[ "$line" == *=* ]] || { echo "✗ not a KEY=value line in $src (the line is not shown)" >&2; exit 1; }
    add "${line%%=*}" "${line#*=}"
  done < "$src"
else
  [ "$#" -gt 0 ] || { sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 1; }
  for k in "$@"; do
    case "$k" in
      *KEY*|*SECRET*|*PASSWORD*|*TOKEN*) read -rsp "$k (not shown): " v; echo ;;
      *) read -rp "$k: " v ;;
    esac
    add "$k" "$v"
  done
fi
[ "${#keys[@]}" -gt 0 ] || { echo "✗ nothing to set" >&2; exit 1; }

# One earlier copy is kept beside the file, readable by root only.
umask 077
cp -p "$ENV_FILE" "$ENV_FILE.bak"
chmod 600 "$ENV_FILE.bak"
for i in "${!keys[@]}"; do
  sed -i "/^${keys[$i]}=/d" "$ENV_FILE"
  printf '%s=%s\n' "${keys[$i]}" "${values[$i]}" >> "$ENV_FILE"
  echo "  set ${keys[$i]} (${#values[$i]} characters)"
done
chmod 600 "$ENV_FILE"
[ "${1:-}" = "--from" ] && rm -f "$src" && echo "  removed $src"
echo "✓ $ENV_FILE updated; the previous version is $ENV_FILE.bak"
echo "  next: infra/scripts/server-deploy.sh"
