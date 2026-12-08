// Writes the unsigned Arachnid (salt 0) deployment payloads of the 4 safu contracts from the forge artifacts (run
// `forge build` first), plus the official Safe v1.5.0 deployments safu reuses (address and codehash, no payload), to
// contracts/deployments.json, sdk/src/deployments.ts and sdk/src/payloads.ts. The earlier deployments' sources in
// contracts/test/legacy share names with src, so forge writes their artifacts under out/legacy.
import { readFileSync, writeFileSync } from 'node:fs';
import { concat, encodeAbiParameters, getCreate2Address, keccak256, pad, zeroHash } from 'viem';

const ARACHNID = '0x4e59b44847b379578588920cA78FbF26c0B4956C';
const root = new URL('..', import.meta.url);
const artifact = (name, dir = '') => {
  const json = JSON.parse(readFileSync(new URL(`contracts/out/${dir}${name}.sol/${name}.json`, root)));
  const [source] = Object.keys(json.metadata.settings.compilationTarget);
  if (!source.startsWith(dir ? `test/${dir}` : 'src/')) throw new Error(`${name}: artifact of ${source}`);
  return json;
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

// [name, constructor args, immutable values in declaration order]; `a` holds the addresses known so far.
const contracts = [
  ['LeanSphincsVerifier', () => [], () => []],
  ['SafuOwnerFactory', (a) => [a.LeanSphincsVerifier], (a) => [a.LeanSphincsVerifier]],
  ['Safu', (a) => [a.SafuOwnerFactory], (a) => [a.SafuOwnerFactory]],
  [
    'SafuMigration',
    (a) => [a.Safu, a.SafuOwnerFactory, a.CompatibilityFallbackHandler],
    (a, self) => [self, a.Safu, a.SafuOwnerFactory, a.CompatibilityFallbackHandler],
  ],
];

// The runtime code as deployed: the artifact with its immutables filled in.
const runtime = (name, values) => {
  const { object, immutableReferences = {} } = artifact(name).deployedBytecode;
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

const payloads = contracts.map(([name, args, immutables]) => {
  const { abi, bytecode } = artifact(name);
  const inputs = abi.find((x) => x.type === 'constructor')?.inputs ?? [];
  const initCode = concat([bytecode.object, encodeAbiParameters(inputs, args(addresses))]);
  const address = getCreate2Address({ from: ARACHNID, salt: zeroHash, bytecode: initCode });
  const codehash = keccak256(runtime(name, immutables(addresses, address)));
  addresses[name] = address;
  return { name, official: false, to: ARACHNID, data: concat([zeroHash, initCode]), address, codehash };
});
const all = [...official, ...payloads];

const generated = '// Generated by scripts/build-payloads.mjs. Do not edit.\n';
// Earlier safu deployments, still on chain: their Safes stay PQ Safes and move to Safu with SafuMigration.migrate.
// factory: the owner factory their Safes check signers against (their owners are its owners until they migrate);
// verifier: the leanSPHINCS verifier that factory's owners call; scheme: the signature scheme it verifies.
// offchainMessages: stored message approvals count for nothing there, so owners sign messages off chain.
const earlierDeployments = [
  { name: 'SafePQ', version: '1.5.0', singleton: '0x1D87fA8a8bf165085564657F8171e66F3a7D3372', migration: '0x1d05671880b35a9dc84a6fC7a3eD068A3Ef7108A', factory: '0x7721d84A589eA0587D7139Ea99d034e2a0BF7359', verifier: '0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61', scheme: 'legacy', offchainMessages: false },
  { name: 'Safu', version: '2.0.0', singleton: '0x0c7B3613fF8Db23e0dDf72f88c57D32F0aDb7446', migration: '0x82728012066881F43D3a2baD1F7CCB65b5D9C12D', factory: '0x7721d84A589eA0587D7139Ea99d034e2a0BF7359', verifier: '0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61', scheme: 'legacy', offchainMessages: false },
  { name: 'Safu', version: '2.0.1', singleton: '0xb1a7D2b99Bf3dfBAa15c2E754006DCb378920F95', migration: '0xD7854177F817d6D069B283a0Ff710703a99eE34F', factory: '0x7721d84A589eA0587D7139Ea99d034e2a0BF7359', verifier: '0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61', scheme: 'legacy', offchainMessages: true },
  { name: 'Safu', version: '2.0.2', singleton: '0x0cC240b9cFe118c6383c9224eC9Ba9B85dd7D77E', migration: '0x8d792A9C57bAc005d4078BdD6A4fF4D97BFF8960', factory: '0x7721d84A589eA0587D7139Ea99d034e2a0BF7359', verifier: '0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61', scheme: 'legacy', offchainMessages: true },
  { name: 'Safu', version: '2.0.3', singleton: '0xd9Bf4D5C9c596a1e53D83C923ACaA4ba9e264243', migration: '0x69202444C941195b3750E134eb8253662cA35BD7', factory: '0xe65c2c0a34333606e3389BC2Db03D07f6FC8c701', verifier: '0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61', scheme: 'legacy', offchainMessages: true },
  { name: 'Safu', version: '2.0.4', singleton: '0x8a9730cf19808ab004759F6f14139C87b48C40DA', migration: '0xd76761422A02958848370e17664a1e1ccA884046', factory: '0x365E56bA2709d63c87541AD59bc40c0C0E1A1FAa', verifier: '0x97440A65BAb301038c26c5A94a4762693145091a', scheme: 'legacy', offchainMessages: true },
];
// Every earlier factory deploys this SafuOwner (keccak 0x79c0aa08..), rebuilt from contracts/test/legacy: the SDK
// predicts their owner addresses with it.
const legacySafuOwner = artifact('SafuOwner', 'legacy/').bytecode.object;
if (keccak256(legacySafuOwner) !== '0x79c0aa08b298fdb712400909abd84a71a489e8a913184e1344d2a15ff055daa9') {
  throw new Error('Legacy SafuOwner creation code');
}
const safuVersion = readFileSync(new URL('contracts/src/Safu.sol', root), 'utf8').match(/function VERSION\(\)[^}]*return "([^"]+)"/)[1];
const write = (path, text) => writeFileSync(new URL(path, root), text);
write('contracts/deployments.json', `[\n${all.map((p) => JSON.stringify(p)).join(',\n')}\n]\n`);
write(
  'sdk/src/deployments.ts',
  `${generated}export const deployments = {\n${all.map((p) => `  ${p.name}: '${p.address}',\n`).join('')}} as const;\n` +
    `export const safuVersion = '${safuVersion}';\n` +
    `export const safuScheme = 'leanvm';\n` +
    `/** Earlier deployments: their Safes are PQ Safes that move to Safu with SafuMigration.migrate. */\n` +
    `export const earlierDeployments = [\n${earlierDeployments.map((d) => `  { name: '${d.name}', version: '${d.version}', singleton: '${d.singleton}', migration: '${d.migration}', factory: '${d.factory}', verifier: '${d.verifier}', scheme: '${d.scheme}', offchainMessages: ${d.offchainMessages} },\n`).join('')}] as const;\n` +
    `export const creationCode = {\n  SafuOwner: '${artifact('SafuOwner').bytecode.object}',\n` +
    `  LegacySafuOwner: '${legacySafuOwner}',\n` +
    `  SafeProxy: '${SAFE_PROXY_CREATION_CODE}',\n} as const;\n`,
);
const entry = (p) =>
  p.official
    ? `  { name: '${p.name}', official: true, address: '${p.address}', codehash: '${p.codehash}' },\n`
    : `  { name: '${p.name}', official: false, to: '${p.to}', data: '${p.data}', address: '${p.address}', codehash: '${p.codehash}' },\n`;
write('sdk/src/payloads.ts', `${generated}export const payloads = [\n${all.map(entry).join('')}] as const;\n`);
for (const p of all) console.log(p.name.padEnd(30), p.address, p.codehash, p.official ? 'official Safe v1.5.0' : 'safu');
