#!/usr/bin/env bash
# Applies the patches to a throwaway copy of an eipay checkout, type-checks the
# result and runs the *.test.ts files beside it there. The checkout itself is not touched;
# it must have its dependencies installed (pnpm install --frozen-lockfile).
#
#   infra/eipay-patches/test.sh /path/to/eipay
set -euo pipefail

src="${1:?usage: test.sh /path/to/eipay}"
here="$(cd "$(dirname "$0")" && pwd)"
[ -d "$src/node_modules" ] || { echo "run 'pnpm install --frozen-lockfile' in $src first" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
git -C "$src" archive HEAD | tar -x -C "$work"
ln -s "$(cd "$src" && pwd)/node_modules" "$work/node_modules"

cd "$work"
node "$here/apply.mjs"
cp "$here/smile-id.test.ts" __tests__/eipayPatchesSmileId.test.ts
cp "$here/phone.test.ts" __tests__/eipayPatchesPhone.test.ts
cp "$here/tier3.test.ts" __tests__/eipayPatchesTier3.test.ts
cp "$here/remit-rate.test.tsx" __tests__/eipayPatchesRemitRate.test.tsx
cp "$here/tier4.test.ts" __tests__/eipayPatchesTier4.test.ts
cp "$here/business.test.ts" __tests__/eipayPatchesBusiness.test.ts
cp "$here/payout-fee.test.ts" __tests__/eipayPatchesPayoutFee.test.ts
cp "$here/refund-accounts.test.ts" __tests__/eipayPatchesRefundAccounts.test.ts
cp "$here/document-check.test.ts" __tests__/eipayPatchesDocumentCheck.test.ts
cp "$here/address-recheck.test.ts" __tests__/eipayPatchesAddressRecheck.test.ts
cp "$here/dojah-id.test.ts" __tests__/eipayPatchesDojahId.test.ts
cp "$here/sanctions.test.ts" __tests__/eipayPatchesSanctions.test.ts
npx tsc --noEmit -p tsconfig.json
# eipay's own jest setup assumes a browser (it stubs window.ethereum); the
# routes run on the server, so these tests use its config without that setup,
# and with "@/" resolved as the application does (theirs points it at app/).
cat > jest.patches.config.js <<'JS'
const base = require("./jest.config.js");
module.exports = async () => ({
  ...(await base()),
  testEnvironment: "node",
  setupFilesAfterEnv: [],
  moduleNameMapper: { "^@/(.*)$": "<rootDir>/$1" },
});
JS
npx jest --config jest.patches.config.js __tests__/eipayPatchesSmileId.test.ts __tests__/eipayPatchesPhone.test.ts __tests__/eipayPatchesTier3.test.ts __tests__/eipayPatchesRemitRate.test.tsx __tests__/eipayPatchesTier4.test.ts __tests__/eipayPatchesBusiness.test.ts __tests__/eipayPatchesPayoutFee.test.ts __tests__/eipayPatchesRefundAccounts.test.ts __tests__/eipayPatchesDocumentCheck.test.ts __tests__/eipayPatchesAddressRecheck.test.ts __tests__/eipayPatchesDojahId.test.ts __tests__/eipayPatchesSanctions.test.ts
npx jest __tests__/smileIdIdValidation.test.ts
