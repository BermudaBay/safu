import { parseAbi } from 'viem';

export const safeAbi = parseAbi([
  'function VERSION() view returns (string)',
  'function getOwners() view returns (address[])',
  'function getThreshold() view returns (uint256)',
  'function nonce() view returns (uint256)',
  'function getModulesPaginated(address start, uint256 pageSize) view returns (address[] array, address next)',
  // Safu 2.0.5's guard lists. Safu 2.0.6 keeps one guard and one module guard, as Safe does (setGuard, setModuleGuard).
  'function getGuards() view returns (address[])',
  'function getModuleGuards() view returns (address[])',
  'function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)',
  'function execTransaction(address to, uint256 value, bytes data, uint8 operation, uint256 safeTxGas, uint256 baseGas, uint256 gasPrice, address gasToken, address refundReceiver, bytes signatures) payable returns (bool)',
  'function addOwnerWithThreshold(address owner, uint256 threshold)',
  'function removeOwner(address prevOwner, address owner, uint256 threshold)',
  'function swapOwner(address prevOwner, address oldOwner, address newOwner)',
  'function changeThreshold(uint256 threshold)',
  'function enableModule(address module)',
  'function disableModule(address prevModule, address module)',
  'function setGuards(address[] guards)',
  'function setModuleGuards(address[] moduleGuards)',
  'function setGuard(address guard)',
  'function setModuleGuard(address moduleGuard)',
  'function setFallbackHandler(address handler)',
  'function approveHash(bytes32 hashToApprove)',
  'event ExecutionSuccess(bytes32 txHash, uint256 payment)',
]);

export const proxyFactoryAbi = parseAbi([
  'function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address proxy)',
]);

export const safuOwnerAbi = parseAbi([
  'function VERIFIER() view returns (address)',
  'function PK_SEED() view returns (bytes20)',
  'function PK_ROOT() view returns (bytes20)',
  'function publicKey() view returns (bytes)',
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
]);

/** The owners of Safu 2.0.5 (n16 keys). */
export const safuOwnerAbiN16 = parseAbi([
  'function VERIFIER() view returns (address)',
  'function PUBLIC_KEY() view returns (bytes32)',
  'function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)',
]);

export const ownerFactoryAbi = parseAbi([
  'function VERIFIER() view returns (address)',
  'function PUBLIC_KEY_LENGTH() view returns (uint256)',
  'function deploy(bytes publicKey) returns (address)',
  'function ownerOf(bytes publicKey) view returns (address)',
  'function isSafuOwner(address owner) view returns (bool)',
  'event OwnerDeployed(address indexed owner, bytes publicKey)',
]);

/** The owner factory of Safu 2.0.5 (n16 keys). */
export const ownerFactoryAbiN16 = parseAbi([
  'function VERIFIER() view returns (address)',
  'function deploy(bytes32 publicKey) returns (address)',
  'function ownerOf(bytes32 publicKey) view returns (address)',
  'function isSafuOwner(address owner) view returns (bool)',
  'event OwnerDeployed(address indexed owner, bytes32 publicKey)',
]);

/** Safu 2.0.6's LeanSphincsVerifier, ethereum/lean-sphincs' standalone verifier (ILeanSphincs): an n20 public key
 *  PK.seed ‖ PK.root, message and signature. It reverts unless the calldata is the canonical encoding, which viem's is. */
export const verifierAbi = parseAbi([
  'function verify(bytes pk, bytes message, bytes sig) pure returns (bool)',
]);

export const migrationAbi = parseAbi([
  'function migrate(bytes[] publicKeys, uint256 threshold)',
  'function deployOwners(bytes[] publicKeys)',
]);

export const multiSendAbi = parseAbi(['function multiSend(bytes transactions) payable']);

export const signMessageLibAbi = parseAbi(['function signMessage(bytes _data)']);

export const erc20Abi = parseAbi([
  'function transfer(address to, uint256 amount) returns (bool)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'function transferFrom(address from, address to, uint256 amount) returns (bool)',
  'function balanceOf(address owner) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function name() view returns (string)',
]);
