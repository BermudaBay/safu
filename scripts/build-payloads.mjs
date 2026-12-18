// Writes the unsigned Arachnid (salt 0) deployment payloads of the 4 safu contracts, the verifier from
// ethereum/lean-sphincs' bytecode and the others from the forge artifacts (run `forge build` first), plus the official
// Safe v1.5.0 deployments safu reuses (address and codehash, no payload), to contracts/deployments.json,
// sdk/src/deployments.ts and sdk/src/payloads.ts. The earlier deployment's sources in contracts/test/legacy share file
// names with src, so artifacts are looked up by their source file.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { concat, encodeAbiParameters, getCreate2Address, keccak256, pad, zeroHash } from 'viem';

const ARACHNID = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
const root = new URL('..', import.meta.url);
const out = new URL('contracts/out/', root);
const outFiles = readdirSync(out, { recursive: true });
const artifact = (name, source) => {
  const found = outFiles
    .filter((file) => basename(file) === `${name}.json`)
    .map((file) => JSON.parse(readFileSync(new URL(file, out))))
    .filter((json) => json.metadata?.settings?.compilationTarget?.[source] === name);
  if (found.length !== 1) throw new Error(`${source}:${name}: ${found.length} artifacts (run forge build)`);
  return found[0];
};

// Safe v1.5.0 canonical deployments (safe-global/safe-deployments, deployments.canonical): the same address and
// codehash on every supported chain. deploy.sh and the app check them before deploying anything.
const official = [
  ['SafeProxyFactory', '0x14F2982D601c9458F93bd70B218933A6f8165e7b', '0x967dae4cda22b0c9ef7f31b010bdc1ceb0af9904b0c3dc060b5302e4c18a4529'],
  ['CompatibilityFallbackHandler', '0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4', '0x3c6a85bcf7b563daa624b884b4e9a1b9fa5371edde7be945d998071a48f28bbc'],
  ['MultiSend', '0x218543288004CD07832472D464648173c77D7eB7', '0xca1147a12963172a93910c5cb2bfa5ad0e941c7f03fc7eb017dd06a8ea4e5604'],
  ['MultiSendCallOnly', '0xA83c336B20401Af773B6219BA5027174338D1836', '0xcdbdcec38d2f1c7d961b0029ff8416b7e86e9974d6f0e9c9580c7d17fcfb6663'],
  ['CreateCall', '0x2Ef5ECfbea521449E4De05EDB1ce63B75eDA90B4', '0x6b7d8d29bdf7004c4617d95041923774f3f7e74b056bff55c1861c9ec92ce54f'],
  ['SignMessageLib', '0x4FfeF8222648872B3dE295Ba1e49110E61f5b5aa', '0xd61840855da008da59a00fc03fb71455b4f70bdca1f56f9504f072ed8d90c50e'],
  ['SimulateTxAccessor', '0x07EfA797c55B5DdE3698d876b277aBb6B893654C', '0x706db4bb6151f75a5b3845724174e201c59046dfbe65b4e5909ad4b88f8f752d'],
].map(([name, address, codehash]) => ({ name, official: true, address, codehash }));
const addresses = Object.fromEntries(official.map((c) => [c.name, c.address]));
// SafeProxyFactory(0x14F2..).proxyCreationCode() (keccak 0x941b3e88..), read from mainnet: the SDK predicts Safu
// proxy addresses with it; the fork suite and e2e check it.
const SAFE_PROXY_CREATION_CODE =
  '0x608060405234801561001057600080fd5b506040516101b63803806101b68339818101604052602081101561003357600080fd5b8101908080519060200190929190505050600073ffffffffffffffffffffffffffffffffffffffff168173ffffffffffffffffffffffffffffffffffffffff1614156100ca576040517f08c379a00000000000000000000000000000000000000000000000000000000081526004018080602001828103825260228152602001806101946022913960400191505060405180910390fd5b806000806101000a81548173ffffffffffffffffffffffffffffffffffffffff021916908373ffffffffffffffffffffffffffffffffffffffff16021790555050607b806101196000396000f3fe608060405260005463a619486e60003560e01c14156024578060601b606c5260206060f35b3660008037600080366000845af43d6000803e806040573d6000fd5b3d6000f3fea2646970667358221220e61834ebd2d8cd909d362bf67c47ef58fd665df38e6dd036ce65611101d072e964736f6c63430007060033496e76616c69642073696e676c65746f6e20616464726573732070726f7669646564';
if (keccak256(SAFE_PROXY_CREATION_CODE) !== '0x941b3e88811b2f33b8e26783c7407d2e978404581a21c9f07abf2cad9cb87e12') {
  throw new Error('SafeProxy creation code');
}

// The verifier is ethereum/lean-sphincs' standalone verifier as upstream assembled it (contracts/lean-sphincs/PINNED):
// its creation code, a constructor followed by the runtime, deployed as is. SafuOwnerFactory takes only that runtime.
const leanSphincs = new URL('contracts/lean-sphincs/', root);
const hexFile = (path) => `0x${readFileSync(new URL(path, leanSphincs), 'utf8').trim()}`;
const verifierInitCode = hexFile('bytecode/leansphincs_initcode.hex');
const verifierRuntime = hexFile('bytecode/leansphincs.hex');
const RUNTIME_CODEHASH = readFileSync(new URL('src/LeanSphincs.sol', leanSphincs), 'utf8').match(
  /RUNTIME_CODEHASH = (0x[0-9a-f]{64});/,
)[1];
if (
  !/^0x([0-9a-f]{2})+$/.test(verifierInitCode) ||
  !verifierInitCode.endsWith(verifierRuntime.slice(2)) ||
  keccak256(verifierRuntime) !== RUNTIME_CODEHASH
) {
  throw new Error('lean-sphincs verifier bytecode');
}

// [name, source, constructor args, immutable values in declaration order]; `a` holds the addresses known so far.
const contracts = [
  ['SafuOwnerFactory', 'src/SafuOwnerFactory.sol', (a) => [a.LeanSphincsVerifier], (a) => [a.LeanSphincsVerifier]],
  ['Safu', 'src/Safu.sol', (a) => [a.SafuOwnerFactory], (a) => [a.SafuOwnerFactory]],
  [
    'SafuMigration',
    'src/SafuMigration.sol',
    (a) => [a.Safu, a.SafuOwnerFactory, a.CompatibilityFallbackHandler],
    (a, self) => [self, a.Safu, a.SafuOwnerFactory, a.CompatibilityFallbackHandler],
  ],
];

// The runtime code as deployed: the artifact with its immutables filled in.
const runtime = (name, source, values) => {
  const { object, immutableReferences = {} } = artifact(name, source).deployedBytecode;
  const ids = Object.keys(immutableReferences).sort((x, y) => x - y);
  if (ids.length !== values.length) throw new Error(`${name}: ${ids.length} immutables, ${values.length} values`);
  let code = object.slice(2);
  ids.forEach((id, i) => {
    const word = pad(values[i]).slice(2);
    for (const { start, length } of immutableReferences[id]) {
      code = code.slice(0, 2 * start) + word.slice(64 - 2 * length) + code.slice(2 * (start + length));
    }
  });
  return `0x${code}`;
};

// `runtimeAt(address)`: the runtime code the init code leaves at its address.
const payload = (name, initCode, runtimeAt) => {
  const address = getCreate2Address({ from: ARACHNID, salt: zeroHash, bytecode: initCode });
  const codehash = keccak256(runtimeAt(address));
  addresses[name] = address;
  return { name, official: false, to: ARACHNID, data: concat([zeroHash, initCode]), address, codehash };
};
const payloads = [
  payload('LeanSphincsVerifier', verifierInitCode, () => verifierRuntime),
  ...contracts.map(([name, source, args, immutables]) => {
    const { abi, bytecode } = artifact(name, source);
    const inputs = abi.find((x) => x.type === 'constructor')?.inputs ?? [];
    const initCode = concat([bytecode.object, encodeAbiParameters(inputs, args(addresses))]);
    return payload(name, initCode, (self) => runtime(name, source, immutables(addresses, self)));
  }),
];
const all = [...official, ...payloads];

const generated = '// Generated by scripts/build-payloads.mjs. Do not edit.\n';
// Earlier safu deployments, still on chain: their Safes move to Safu with SafuMigration.migrate, signed by their own
// owners. factory: the owner factory their Safes check signers against; verifier: the leanSPHINCS verifier that
// factory's owners call; scheme: the parameter set it verifies; offchainMessages: stored message approvals count for
// nothing there, so owners sign messages off chain.
const earlierFile = JSON.parse(readFileSync(new URL('contracts/test/fixtures/deployments-2.0.5.json', root)));
const at = (name) => earlierFile.find((c) => c.name === name).address;
const earlierDeployments = [
  {
    name: 'Safu', version: '2.0.5', singleton: at('Safu'), migration: at('SafuMigration'), factory: at('SafuOwnerFactory'),
    verifier: at('LeanSphincsVerifier'), scheme: 'n16', offchainMessages: true,
  },
];
// The 2.0.5 factory deploys this SafuOwner (keccak 0xb59d91ee..), rebuilt from contracts/test/legacy/v2.0.5: the SDK
// predicts its owner addresses with it.
const safuOwnerN16 = artifact('SafuOwner', 'test/legacy/v2.0.5/SafuOwner.sol').bytecode.object;
if (keccak256(safuOwnerN16) !== '0xb59d91ee1d28f79cfc74a1d52f27247acb7ebb748fd4b9e8c70ea06c2e56d6e2') {
  throw new Error('Safu 2.0.5 SafuOwner creation code');
}
const earlierEntry = (d) =>
  `  { name: '${d.name}', version: '${d.version}', singleton: '${d.singleton}', migration: '${d.migration}', factory: '${d.factory}', ` +
  `verifier: '${d.verifier}', scheme: '${d.scheme}', offchainMessages: ${d.offchainMessages} },\n`;
const safuVersion = readFileSync(new URL('contracts/src/Safu.sol', root), 'utf8').match(/function VERSION\(\)[^}]*return "([^"]+)"/)[1];
const write = (path, text) => writeFileSync(new URL(path, root), text);
write('contracts/deployments.json', `[\n${all.map((p) => JSON.stringify(p)).join(',\n')}\n]\n`);
write(
  'sdk/src/deployments.ts',
  `${generated}export const deployments = {\n${all.map((p) => `  ${p.name}: '${p.address}',\n`).join('')}} as const;\n` +
    `export const safuVersion = '${safuVersion}';\n` +
    `export const safuScheme = 'n20';\n` +
    `/** Earlier deployments: their Safes move to Safu with SafuMigration.migrate, signed by their own owners. */\n` +
    `export const earlierDeployments = [\n${earlierDeployments.map(earlierEntry).join('')}] as const;\n` +
    `export const creationCode = {\n  SafuOwner: '${artifact('SafuOwner', 'src/SafuOwner.sol').bytecode.object}',\n` +
    `  SafuOwnerN16: '${safuOwnerN16}',\n` +
    `  SafeProxy: '${SAFE_PROXY_CREATION_CODE}',\n} as const;\n`,
);
const entry = (p) =>
  p.official
    ? `  { name: '${p.name}', official: true, address: '${p.address}', codehash: '${p.codehash}' },\n`
    : `  { name: '${p.name}', official: false, to: '${p.to}', data: '${p.data}', address: '${p.address}', codehash: '${p.codehash}' },\n`;
write('sdk/src/payloads.ts', `${generated}export const payloads = [\n${all.map(entry).join('')}] as const;\n`);
for (const p of all) console.log(p.name.padEnd(30), p.address, p.codehash, p.official ? 'official Safe v1.5.0' : 'safu');
