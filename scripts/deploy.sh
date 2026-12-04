#!/usr/bin/env bash
# Deploys safu's 4 contracts through the Arachnid deployer (salt 0) from contracts/deployments.json, on top of the
# official Safe v1.5.0 deployments, which it only checks (and refuses to deploy without). Idempotent: a contract whose
# address already holds code is only checked. Signs with the keystore cast reads from $ETH_KEYSTORE or
# $ETH_KEYSTORE_ACCOUNT (password: prompt or $ETH_PASSWORD file), or else sends from $DEPLOYER with --unlocked (anvil;
# default: anvil's first account). It takes no raw key: cast would get it on its command line.
# Usage: scripts/deploy.sh <rpc-url>
set -euo pipefail

rpc=${1:?usage: deploy.sh <rpc-url>}
payloads=$(dirname "$0")/../contracts/deployments.json
arachnid=0x4e59b44847b379578588920cA78FbF26c0B4956C

field() { sed -E "s/.*\"$1\":\"([^\"]*)\".*/\1/" <<<"$2"; }
# keccak of the code (not `cast codehash`, whose eth_getProof some RPCs and anvil forks of old blocks refuse).
codehash() { cast keccak "$(cast code "$1" --rpc-url "$rpc")"; }

# 1. The official Safe v1.5.0 contracts must already be on this chain, with their canonical codehashes.
missing=()
while IFS= read -r entry; do
  name=$(field name "$entry")
  address=$(field address "$entry")
  actual=$(codehash "$address")
  if [ "$actual" != "$(field codehash "$entry")" ]; then
    missing+=("$name ($address)")
  else
    printf '%-30s %s official Safe v1.5.0\n' "$name" "$address"
  fi
done < <(grep '"official":true' "$payloads")
if [ ${#missing[@]} -ne 0 ]; then
  echo "Safe v1.5.0 contracts missing or with unexpected code on this chain: ${missing[*]}" >&2
  echo "safu reuses the official Safe v1.5.0 deployments; deploy them first (safe-global/safe-smart-account)." >&2
  exit 1
fi

if [ "$(cast codesize "$arachnid" --rpc-url "$rpc")" = 0 ]; then
  echo "No Arachnid deployer at $arachnid on this chain" >&2
  exit 1
fi
if [ -n "${ETH_KEYSTORE:-}${ETH_KEYSTORE_ACCOUNT:-}" ]; then
  auth=()
elif [ -n "${DEPLOYER_PRIVATE_KEY:-}" ]; then
  echo "deploy.sh takes no raw key: cast wallet import deployer --interactive, then set ETH_KEYSTORE_ACCOUNT=deployer" >&2
  exit 1
else
  auth=(--unlocked --from "${DEPLOYER:-0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266}")
fi

# 2. The 4 safu contracts, in order.
while IFS= read -r entry; do
  name=$(field name "$entry")
  address=$(field address "$entry")
  codehash=$(field codehash "$entry")
  if [ "$(cast codesize "$address" --rpc-url "$rpc")" = 0 ]; then
    cast send "$(field to "$entry")" "$(field data "$entry")" --rpc-url "$rpc" ${auth[@]+"${auth[@]}"} >/dev/null
    status=deployed
  else
    status=present
  fi
  actual=$(codehash "$address")
  if [ "$actual" != "$codehash" ]; then
    echo "$name at $address: codehash $actual, expected $codehash" >&2
    exit 1
  fi
  printf '%-30s %s %s\n' "$name" "$address" "$status"
done < <(grep '"official":false' "$payloads")
