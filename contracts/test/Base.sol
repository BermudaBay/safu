// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Test, console} from "forge-std/Test.sol";
import {Enum} from "../src/safe/libraries/Enum.sol";
import {Safe} from "../src/safe/Safe.sol";
import {SafeProxyFactory} from "../src/safe/proxies/SafeProxyFactory.sol";
import {CompatibilityFallbackHandler} from "../src/safe/handler/CompatibilityFallbackHandler.sol";
import {MultiSendCallOnly} from "../src/safe/libraries/MultiSendCallOnly.sol";
bytes32 constant FALLBACK_HANDLER_STORAGE_SLOT = 0x6c9a6c4a39284e37ed1cf53d337577d14212a4870fb976a4366c693b939918d5;
bytes32 constant GUARD_STORAGE_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8;
bytes32 constant MODULE_GUARD_STORAGE_SLOT = 0xb104e0b93118902c651344349b610029d694cfdec91c589c91ebafbcd0289947;
import {LeanSphincs} from "../lean-sphincs/src/LeanSphincs.sol";
import {VERIFIER_INIT_CODE} from "./fixtures/leansphincs/LeanSphincsFixtures.sol";
import {Safu} from "../src/Safu.sol";
import {SafuMigration} from "../src/SafuMigration.sol";
import {SafuOwnerFactory} from "../src/SafuOwnerFactory.sol";
import {SafuMigration as SafuMigration205} from "./legacy/v2.0.5/SafuMigration.sol";
import {SafuOwnerFactory as SafuOwnerFactory205} from "./legacy/v2.0.5/SafuOwnerFactory.sol";

/// Counts its checks, of Safe and module transactions alike; accepts every interface, so it serves as transaction and
/// module guard of every Safe version.
contract CountingGuard {
    uint256 public pre;
    uint256 public post;
    bool public blocked;

    function setBlocked(bool value) external {
        blocked = value;
    }

    function checkTransaction(address, uint256, bytes memory, Enum.Operation, uint256, uint256, uint256, address, address, bytes memory, address)
        external
    {
        require(!blocked, "Blocked by guard");
        ++pre;
    }

    function checkAfterExecution(bytes32, bool) external {
        ++post;
    }

    function checkModuleTransaction(address, uint256, bytes memory, Enum.Operation, address) external returns (bytes32) {
        require(!blocked, "Blocked by guard");
        return bytes32(++pre);
    }

    function checkAfterModuleExecution(bytes32, bool) external {
        ++post;
    }

    function supportsInterface(bytes4) external pure returns (bool) {
        return true;
    }
}

/// Measures the gas of a nested call, which forge does not meter as a transaction of its own (isolation mode).
contract GasMeter {
    function measure(address to, bytes memory data) external returns (uint256 used) {
        bool ok;
        used = gasleft();
        assembly ("memory-safe") {
            ok := call(gas(), to, 0, add(data, 0x20), mload(data), 0, 0)
        }
        used -= gasleft();
        require(ok, "call failed");
    }
}

abstract contract Base is Test {
    address internal constant ARACHNID = 0x4e59b44847b379578588920cA78FbF26c0B4956C;
    bytes internal constant ARACHNID_CODE =
        hex"7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffe03601600081602082378035828234f58015156039578182fd5b8082525050506014600cf3";
    // Safu 2.0.5 (leanSPHINCS n16), whose Safes upgrade to this Safu: test/fixtures/deployments-2.0.5.json.
    address internal constant VERIFIER_205 = 0x920115EeEDc9CF2A6F0f3E169FDd921090ee7931;
    SafuOwnerFactory205 internal constant FACTORY_205 = SafuOwnerFactory205(0x3f4Aa8446D2BcA8B3A7D80fA7696e06AFafcd695);
    address internal constant SAFU_205 = 0x55d142b5b04289EC9d70ffA91CA71A1ce9c96366;
    address internal constant MIGRATION_205 = 0xdC1D82c91521aaC92ab3FB8E0bC4112D2C8C5D04;
    // The official Safe v1.5.0 canonical deployments, which safu reuses.
    address internal constant SAFE_PROXY_FACTORY = 0x14F2982D601c9458F93bd70B218933A6f8165e7b;
    address internal constant COMPATIBILITY_FALLBACK_HANDLER = 0x3EfCBb83A4A7AfcB4F68D501E2c2203a38be77f4;
    address internal constant MULTI_SEND = 0x218543288004CD07832472D464648173c77D7eB7;
    address internal constant MULTI_SEND_CALL_ONLY = 0xA83c336B20401Af773B6219BA5027174338D1836;
    address internal constant CREATE_CALL = 0x2Ef5ECfbea521449E4De05EDB1ce63B75eDA90B4;
    address internal constant SIGN_MESSAGE_LIB = 0x4FfeF8222648872B3dE295Ba1e49110E61f5b5aa;
    address internal constant SIMULATE_TX_ACCESSOR = 0x07EfA797c55B5DdE3698d876b277aBb6B893654C;
    string internal constant SIGNER = "cache/cargo/release/lean-sphincs-signer";
    address internal constant RECIPIENT = address(0xdEaD);
    Enum.Operation internal constant CALL = Enum.Operation.Call;
    Enum.Operation internal constant DELEGATECALL = Enum.Operation.DelegateCall;

    address internal verifier;
    SafuOwnerFactory internal factory;
    Safu internal singleton;
    CompatibilityFallbackHandler internal handler;
    SafeProxyFactory internal proxyFactory;
    SafuMigration internal migration;
    MultiSendCallOnly internal multiSendCallOnly;
    address internal submitter = makeAddr("submitter");
    uint256 internal saltNonce;

    /// Deploys the 4 safu contracts through the Arachnid deployer with salt 0, in the order of scripts/deploy.sh, on
    /// top of the official Safe v1.5.0 deployments. Where those are missing (the local suite), it puts the vendored,
    /// source-identical copies at their addresses.
    function deployAll() internal returns (address[] memory addresses) {
        if (ARACHNID.code.length == 0) vm.etch(ARACHNID, ARACHNID_CODE);
        official("src/safe/proxies/SafeProxyFactory.sol:SafeProxyFactory", SAFE_PROXY_FACTORY);
        official("src/safe/handler/CompatibilityFallbackHandler.sol:CompatibilityFallbackHandler", COMPATIBILITY_FALLBACK_HANDLER);
        official("src/safe/libraries/MultiSend.sol:MultiSend", MULTI_SEND);
        official("src/safe/libraries/MultiSendCallOnly.sol:MultiSendCallOnly", MULTI_SEND_CALL_ONLY);
        official("src/safe/libraries/CreateCall.sol:CreateCall", CREATE_CALL);
        official("src/safe/libraries/SignMessageLib.sol:SignMessageLib", SIGN_MESSAGE_LIB);
        official("src/safe/accessors/SimulateTxAccessor.sol:SimulateTxAccessor", SIMULATE_TX_ACCESSOR);
        handler = CompatibilityFallbackHandler(COMPATIBILITY_FALLBACK_HANDLER);
        proxyFactory = SafeProxyFactory(SAFE_PROXY_FACTORY);
        multiSendCallOnly = MultiSendCallOnly(MULTI_SEND_CALL_ONLY);

        addresses = new address[](4);
        verifier = addresses[0] = create2(vm.parseBytes(vm.readFile(VERIFIER_INIT_CODE)));
        assertEq(verifier.codehash, LeanSphincs.RUNTIME_CODEHASH, "verifier");
        factory = SafuOwnerFactory(addresses[1] = create2(bytes.concat(type(SafuOwnerFactory).creationCode, abi.encode(verifier))));
        singleton = Safu(payable(addresses[2] = create2(bytes.concat(type(Safu).creationCode, abi.encode(factory)))));
        migration = SafuMigration(
            addresses[3] = create2(bytes.concat(type(SafuMigration).creationCode, abi.encode(singleton, factory, handler)))
        );
    }

    /// Deploys Safu 2.0.5 from its exact payloads where it is missing, after `deployAll`, and checks its codehashes.
    function deploy205() internal {
        string memory json = vm.readFile("test/fixtures/deployments-2.0.5.json");
        address[4] memory expected = [VERIFIER_205, address(FACTORY_205), SAFU_205, MIGRATION_205];
        string[4] memory names = ["LeanSphincsVerifier", "SafuOwnerFactory", "Safu", "SafuMigration"];
        for (uint256 i = 0; i < 4; ++i) {
            string memory key = string.concat("$[", vm.toString(i + 7), "]");
            assertEq(vm.parseJsonString(json, string.concat(key, ".name")), names[i]);
            assertEq(vm.parseJsonAddress(json, string.concat(key, ".address")), expected[i], names[i]);
            if (expected[i].code.length == 0) {
                (bool ok, ) = ARACHNID.call(vm.parseJsonBytes(json, string.concat(key, ".data")));
                require(ok && expected[i].code.length != 0, "2.0.5 payload failed");
            }
            assertEq(expected[i].codehash, vm.parseJsonBytes32(json, string.concat(key, ".codehash")), names[i]);
        }
    }

    /// The address and codehash deployments.json lists for the safu contract `name`.
    function deployment(string memory name) internal view returns (address addr, bytes32 codehash) {
        string memory json = vm.readFile("deployments.json");
        for (uint256 i = 0; vm.keyExistsJson(json, string.concat("$[", vm.toString(i), "]")); ++i) {
            string memory key = string.concat("$[", vm.toString(i), "]");
            if (keccak256(bytes(vm.parseJsonString(json, string.concat(key, ".name")))) != keccak256(bytes(name))) continue;
            return (vm.parseJsonAddress(json, string.concat(key, ".address")), vm.parseJsonBytes32(json, string.concat(key, ".codehash")));
        }
        revert(string.concat("not in deployments.json: ", name));
    }

    function official(string memory artifact, address where) internal {
        if (where.code.length == 0) deployCodeTo(artifact, where);
    }

    function create2(bytes memory initCode) internal returns (address deployed) {
        deployed = vm.computeCreate2Address(0, keccak256(initCode), ARACHNID);
        if (deployed.code.length != 0) return deployed;
        (bool ok, ) = ARACHNID.call(bytes.concat(bytes32(0), initCode));
        require(ok && deployed.code.length != 0, "create2 failed");
    }

    // ---------------------------------------------------------------- keys and signatures

    function seed(uint256 key) internal pure returns (bytes32) {
        return keccak256(abi.encode("safu test key", key));
    }

    /// The leanSPHINCS n20 public key of `key` (40 bytes, real signer over FFI).
    function publicKey(uint256 key) internal returns (bytes memory) {
        return signer("n20", "keygen", seed(key), "");
    }

    function publicKeys(uint256[] memory keys) internal returns (bytes[] memory pks) {
        pks = new bytes[](keys.length);
        for (uint256 i = 0; i < keys.length; ++i) pks[i] = publicKey(keys[i]);
    }

    function ownerOf(uint256 key) internal returns (address) {
        return factory.ownerOf(publicKey(key));
    }

    /// The n20 signature by `key` of the owner message `0x0000000000000000 ‖ digest`.
    function sign(uint256 key, bytes32 digest) internal returns (bytes memory) {
        return signer("n20", "sign", seed(key), bytes.concat(bytes8(0), digest));
    }

    /// `PK.seed` and `PK.root` of the 40-byte public key `pk`.
    function halves(bytes memory pk) internal pure returns (bytes20 pkSeed, bytes20 pkRoot) {
        require(pk.length == 40, "not an n20 key");
        bytes32 first;
        bytes32 second;
        assembly ("memory-safe") {
            first := mload(add(pk, 0x20))
            second := mload(add(pk, 0x34))
        }
        return (bytes20(first), bytes20(second));
    }

    /// v = 0 signatures of the owners of `keys` over `hash`, sorted by owner.
    function pqSignatures(uint256[] memory keys, bytes32 hash) internal returns (bytes memory) {
        uint256 n = keys.length;
        address[] memory owners = new address[](n);
        bytes[] memory sigs = new bytes[](n);
        for (uint256 i = 0; i < n; ++i) {
            owners[i] = ownerOf(keys[i]);
            sigs[i] = sign(keys[i], keccak256(abi.encode(owners[i], hash)));
        }
        return packContractSignatures(owners, sigs);
    }

    /// The Safu 2.0.5 (n16) public key of `key`: the same seed as `publicKey(key)`.
    function publicKey205(uint256 key) internal returns (bytes32) {
        return bytes32(signer("n16", "keygen", seed(key), ""));
    }

    function publicKeys205(uint256[] memory keys) internal returns (bytes32[] memory pks) {
        pks = new bytes32[](keys.length);
        for (uint256 i = 0; i < keys.length; ++i) pks[i] = publicKey205(keys[i]);
    }

    function ownerOf205(uint256 key) internal returns (address) {
        return FACTORY_205.ownerOf(publicKey205(key));
    }

    /// The n16 signature by `key` of the 32-byte owner message `digest`, as Safu 2.0.5 owners verify.
    function sign205(uint256 key, bytes32 digest) internal returns (bytes memory) {
        return signer("n16", "sign", seed(key), abi.encode(digest));
    }

    /// v = 0 signatures of the Safu 2.0.5 owners of `keys` over `hash`, sorted by owner.
    function pqSignatures205(uint256[] memory keys, bytes32 hash) internal returns (bytes memory) {
        uint256 n = keys.length;
        address[] memory owners = new address[](n);
        bytes[] memory sigs = new bytes[](n);
        for (uint256 i = 0; i < n; ++i) {
            owners[i] = ownerOf205(keys[i]);
            sigs[i] = sign205(keys[i], keccak256(abi.encode(owners[i], hash)));
        }
        return packContractSignatures(owners, sigs);
    }

    /// Runs the signer of `scheme` (n20 or n16); `message` is left out when empty.
    function signer(string memory scheme, string memory command, bytes32 secret, bytes memory message)
        internal
        returns (bytes memory)
    {
        string[] memory args = new string[](message.length == 0 ? 5 : 6);
        (args[0], args[1], args[2], args[3], args[4]) = (SIGNER, "--scheme", scheme, command, vm.toString(secret));
        if (message.length != 0) args[5] = vm.toString(message);
        return vm.ffi(args);
    }

    function packContractSignatures(address[] memory owners, bytes[] memory sigs) internal pure returns (bytes memory head) {
        uint256 n = owners.length;
        for (uint256 i = 1; i < n; ++i) {
            for (uint256 j = i; j > 0 && owners[j - 1] > owners[j]; --j) {
                (owners[j - 1], owners[j]) = (owners[j], owners[j - 1]);
                (sigs[j - 1], sigs[j]) = (sigs[j], sigs[j - 1]);
            }
        }
        bytes memory tail;
        for (uint256 i = 0; i < n; ++i) {
            head = abi.encodePacked(head, uint256(uint160(owners[i])), n * 65 + tail.length, uint8(0));
            tail = abi.encodePacked(tail, sigs[i].length, sigs[i]);
        }
        return bytes.concat(head, tail);
    }

    /// ECDSA signatures of the owners `keys` over `hash`, sorted by owner.
    function ecdsaSignatures(uint256[] memory keys, bytes32 hash) internal pure returns (bytes memory sigs) {
        uint256[] memory sorted = new uint256[](keys.length);
        for (uint256 i = 0; i < keys.length; ++i) {
            sorted[i] = keys[i];
            for (uint256 j = i; j > 0 && vm.addr(sorted[j - 1]) > vm.addr(sorted[j]); --j) {
                (sorted[j - 1], sorted[j]) = (sorted[j], sorted[j - 1]);
            }
        }
        for (uint256 i = 0; i < sorted.length; ++i) {
            (uint8 v, bytes32 r, bytes32 s) = vm.sign(sorted[i], hash);
            sigs = abi.encodePacked(sigs, r, s, v);
        }
    }

    // ---------------------------------------------------------------- Safes

    function list(uint256 a) internal pure returns (uint256[] memory l) {
        l = new uint256[](1);
        l[0] = a;
    }

    function list(uint256 a, uint256 b) internal pure returns (uint256[] memory l) {
        l = new uint256[](2);
        (l[0], l[1]) = (a, b);
    }

    function list(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory l) {
        l = new uint256[](3);
        (l[0], l[1], l[2]) = (a, b, c);
    }

    function list(uint256 a, uint256 b, uint256 c, uint256 d, uint256 e) internal pure returns (uint256[] memory l) {
        l = new uint256[](5);
        (l[0], l[1], l[2], l[3], l[4]) = (a, b, c, d, e);
    }

    /// A new Safu owned by the owners of `keys`, which its setup deploys through `SafuMigration.deployOwners`.
    function createSafe(uint256[] memory keys, uint256 threshold) internal returns (Safu safe) {
        address[] memory owners = new address[](keys.length);
        for (uint256 i = 0; i < keys.length; ++i) owners[i] = ownerOf(keys[i]);
        bytes memory setupData = abi.encodeCall(SafuMigration.deployOwners, (publicKeys(keys)));
        safe = Safu(payable(createProxy(address(singleton), owners, threshold, address(migration), setupData)));
    }

    /// A new Safu 2.0.5 owned by the 2.0.5 owners of `keys`, set up through its own migration, as the 2.0.5 SDK did.
    function createSafe205(uint256[] memory keys, uint256 threshold) internal returns (address) {
        address[] memory owners = new address[](keys.length);
        for (uint256 i = 0; i < keys.length; ++i) owners[i] = ownerOf205(keys[i]);
        bytes memory setupData = abi.encodeCall(SafuMigration205.deployOwners, (publicKeys205(keys)));
        return createProxy(SAFU_205, owners, threshold, MIGRATION_205, setupData);
    }

    function createProxy(address impl, address[] memory owners, uint256 threshold, address to, bytes memory data)
        internal
        returns (address safe)
    {
        bytes memory init = abi.encodeCall(Safe.setup, (owners, threshold, to, data, address(handler), address(0), 0, payable(0)));
        safe = address(proxyFactory.createProxyWithNonce(impl, init, saltNonce++));
        vm.deal(safe, 10 ether);
    }

    function txHash(address safe, address to, uint256 value, bytes memory data, Enum.Operation op) internal view returns (bytes32) {
        uint256 nonce = Safe(payable(safe)).nonce();
        return Safe(payable(safe)).getTransactionHash(to, value, data, op, 0, 0, 0, address(0), address(0), nonce);
    }

    /// Submits a Safe transaction from `submitter`, an EOA with no role in the Safe.
    function execute(address safe, address to, uint256 value, bytes memory data, Enum.Operation op, bytes memory signatures)
        internal
        returns (bool)
    {
        vm.prank(submitter);
        return Safe(payable(safe)).execTransaction(to, value, data, op, 0, 0, 0, address(0), payable(0), signatures);
    }

    function executePQ(address safe, uint256[] memory keys, address to, uint256 value, bytes memory data, Enum.Operation op)
        internal
        returns (bool)
    {
        return execute(safe, to, value, data, op, pqSignatures(keys, txHash(safe, to, value, data, op)));
    }

    function executePQ205(address safe, uint256[] memory keys, address to, uint256 value, bytes memory data, Enum.Operation op)
        internal
        returns (bool)
    {
        return execute(safe, to, value, data, op, pqSignatures205(keys, txHash(safe, to, value, data, op)));
    }

    function executeECDSA(address safe, uint256[] memory keys, address to, uint256 value, bytes memory data, Enum.Operation op)
        internal
        returns (bool)
    {
        return execute(safe, to, value, data, op, ecdsaSignatures(keys, txHash(safe, to, value, data, op)));
    }

    // ---------------------------------------------------------------- checks

    function assertOwners(address safe, uint256[] memory keys) internal {
        address[] memory owners = Safe(payable(safe)).getOwners();
        assertEq(owners.length, keys.length, "owner count");
        for (uint256 i = 0; i < keys.length; ++i) {
            assertEq(owners[i], ownerOf(keys[i]), "owner");
            assertTrue(factory.isSafuOwner(owners[i]), "registered");
        }
    }

    function singletonOf(address safe) internal view returns (address) {
        return address(uint160(uint256(vm.load(safe, 0))));
    }

    /// Asserts the state of a Safe migrated to Safu: owners, threshold, the fallback handler and, if
    /// `legacyCleared` (first migration), no modules and no guards.
    function assertMigrated(address safe, uint256[] memory keys, uint256 threshold, bool legacyCleared) internal {
        Safu pq = Safu(payable(safe));
        assertEq(singletonOf(safe), address(singleton), "singleton");
        assertOwners(safe, keys);
        assertEq(pq.getThreshold(), threshold, "threshold");
        assertEq(pq.VERSION(), "2.0.6", "version");
        assertEq(address(uint160(uint256(vm.load(safe, FALLBACK_HANDLER_STORAGE_SLOT)))), address(handler), "handler");
        if (legacyCleared) {
            (address[] memory modules, ) = pq.getModulesPaginated(address(1), 10);
            assertEq(modules.length, 0, "modules");
            assertEq(vm.load(safe, GUARD_STORAGE_SLOT), bytes32(0), "guards");
            assertEq(vm.load(safe, MODULE_GUARD_STORAGE_SLOT), bytes32(0), "module guards");
        }
    }

    /// Executes a 1 wei transfer signed by the owners of `keys` and logs the gas of the whole transaction:
    /// 21,000 + max(4 * tokens + execution, 10 * tokens) (EIP-7623), with execution measured on cold state.
    function measureTransfer(string memory label, address safe, uint256[] memory keys) internal returns (uint256 txGas) {
        bytes memory signatures = pqSignatures(keys, txHash(safe, RECIPIENT, 1, "", CALL));
        bytes memory callData = abi.encodeCall(Safe.execTransaction, (RECIPIENT, 1, "", CALL, 0, 0, 0, address(0), payable(0), signatures));
        address[] memory owners = Safe(payable(safe)).getOwners();
        for (uint256 i = 0; i < owners.length; ++i) vm.cool(owners[i]);
        vm.cool(safe);
        vm.cool(singletonOf(safe));
        vm.cool(address(factory));
        vm.cool(verifier);
        vm.cool(RECIPIENT);
        GasMeter meter = new GasMeter();
        uint256 balance = RECIPIENT.balance;
        // The meter's CALL pays 2,600 for the cold Safe, which is warm as `tx.to` of a real transaction.
        uint256 execution = meter.measure(safe, callData) - 2600;
        assertEq(RECIPIENT.balance, balance + 1);
        uint256 tokens;
        for (uint256 i = 0; i < callData.length; ++i) tokens += callData[i] == 0 ? 1 : 4;
        uint256 standard = 21000 + 4 * tokens + execution;
        uint256 floor = 21000 + 10 * tokens;
        txGas = standard > floor ? standard : floor;
        console.log(string.concat("GAS ", label, ": tx ", vm.toString(txGas), " (", standard > floor ? "standard" : "EIP-7623 floor", ")"));
        console.log(string.concat("    execution ", vm.toString(execution), ", calldata ", vm.toString(callData.length), " B"));
        console.log(string.concat("    standard ", vm.toString(standard), ", floor ", vm.toString(floor)));
    }
}
