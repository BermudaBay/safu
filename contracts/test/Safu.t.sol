// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base, CountingGuard, GUARD_STORAGE_SLOT, MODULE_GUARD_STORAGE_SLOT, Safe} from "./Base.sol";
import {LeanSphincs} from "../lean-sphincs/src/LeanSphincs.sol";
import {Safu} from "../src/Safu.sol";
import {SafuOwner} from "../src/SafuOwner.sol";
import {SafuOwnerFactory} from "../src/SafuOwnerFactory.sol";
import {CompatibilityFallbackHandler} from "../src/safe/handler/CompatibilityFallbackHandler.sol";
import {MultiSendCallOnly} from "../src/safe/libraries/MultiSendCallOnly.sol";
import {SafuMigration} from "../src/SafuMigration.sol";

contract Reverter {
    fallback() external payable {
        revert("Sub-call failed");
    }
}

contract LimitedCaller {
    function isValidSignature(address owner, bytes32 hash, bytes calldata sig, uint256 gasLimit) external view returns (bytes4) {
        return SafuOwner(owner).isValidSignature{gas: gasLimit}(hash, sig);
    }
}

/// Writes modules[module] and owners[owner] (slots 1 and 2) without linking them, as a setup or delegatecall payload could.
contract Planter {
    function plant(address migration, bytes[] calldata keys, address module, address owner) external {
        if (keys.length != 0) {
            (bool ok, ) = migration.delegatecall(abi.encodeCall(SafuMigration.deployOwners, (keys)));
            require(ok);
        }
        assembly ("memory-safe") {
            mstore(0, module)
            mstore(32, 1)
            sstore(keccak256(0, 64), 0xdead)
            if owner {
                mstore(0, owner)
                mstore(32, 2)
                sstore(keccak256(0, 64), 0xdead)
            }
        }
    }
}

contract SafuTest is Base {
    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant INVALID = 0xffffffff;

    function setUp() public {
        deployAll();
    }

    // ---------------------------------------------------------------- deployment

    /// The 4 contracts deploy to the addresses and codehashes of deployments.json, which the payloads and the SDK use.
    function test_deploymentIsCanonical() public view {
        address[4] memory deployed = [verifier, address(factory), address(singleton), address(migration)];
        string[4] memory names = ["LeanSphincsVerifier", "SafuOwnerFactory", "Safu", "SafuMigration"];
        for (uint256 i = 0; i < 4; ++i) {
            (address addr, bytes32 codehash) = deployment(names[i]);
            assertEq(deployed[i], addr, names[i]);
            assertEq(addr.codehash, codehash, names[i]);
        }
    }

    /// The SDK predicts owner and Safe addresses from the artifacts' creation code.
    function test_creationCodeMatchesArtifacts() public {
        bytes memory pk = publicKey(0);
        (bytes20 pkSeed, bytes20 pkRoot) = halves(pk);
        bytes memory initCode = bytes.concat(vm.getCode("src/SafuOwner.sol:SafuOwner"), abi.encode(verifier, pkSeed, pkRoot));
        assertEq(factory.ownerOf(pk), vm.computeCreate2Address(0, keccak256(initCode), address(factory)));
        assertEq(keccak256(proxyFactory.proxyCreationCode()), keccak256(vm.getCode("src/safe/proxies/SafeProxy.sol:SafeProxy")));
    }

    /// The owner and the factory take only a verifier with ethereum/lean-sphincs' runtime codehash.
    function test_constructorGuards() public {
        address[2] memory others = [address(0xbeef), address(factory)];
        for (uint256 i = 0; i < others.length; ++i) {
            bytes memory refused = abi.encodeWithSelector(
                LeanSphincs.InvalidVerifierCodehash.selector,
                others[i],
                others[i].codehash,
                LeanSphincs.RUNTIME_CODEHASH
            );
            vm.expectRevert(refused);
            new SafuOwner(others[i], bytes20(0), bytes20(0));
            vm.expectRevert(refused);
            new SafuOwnerFactory(others[i]);
        }
        vm.expectRevert(bytes("No factory"));
        new Safu(address(0xbeef));
    }

    // ---------------------------------------------------------------- SafuOwner and factory

    function test_owner_validatesSignatures() public {
        bytes memory pk = publicKey(0);
        assertEq(pk.length, 40);
        SafuOwner owner = SafuOwner(factory.deploy(pk));
        assertEq(owner.VERIFIER(), verifier);
        assertEq(owner.publicKey(), pk);
        (bytes20 pkSeed, bytes20 pkRoot) = halves(pk);
        assertEq(owner.PK_SEED(), pkSeed);
        assertEq(owner.PK_ROOT(), pkRoot);

        bytes32 hash = keccak256("message");
        bytes32 digest = keccak256(abi.encode(address(owner), hash));
        bytes memory sig = sign(0, digest);
        assertEq(sig.length, 6772);
        assertEq(owner.isValidSignature(hash, sig), MAGIC);

        assertEq(owner.isValidSignature(bytes32(0), sig), INVALID, "wrong hash");
        assertEq(SafuOwner(factory.deploy(publicKey(1))).isValidSignature(hash, sig), INVALID, "other key");
        assertEq(owner.isValidSignature(hash, sign(0, hash)), INVALID, "digest not bound to the owner");
        bytes memory unprefixed = signer("n20", "sign", seed(0), bytes.concat(digest, bytes8(0)));
        assertEq(owner.isValidSignature(hash, unprefixed), INVALID, "digest not zero-prefixed");
        assertEq(owner.isValidSignature(hash, sign205(0, digest)), INVALID, "2.0.5 signature of the same seed");
        bytes memory tampered = bytes.concat(sig);
        tampered[100] ^= 0x01;
        assertEq(owner.isValidSignature(hash, tampered), INVALID, "tampered");
        bytes memory truncated = bytes.concat(sig);
        assembly ("memory-safe") {
            mstore(truncated, sub(mload(truncated), 1))
        }
        assertEq(owner.isValidSignature(hash, truncated), INVALID, "truncated");
        assertEq(owner.isValidSignature(hash, bytes.concat(sig, hex"00")), INVALID, "extended");
        assertEq(owner.isValidSignature(hash, ""), INVALID, "empty");
        LimitedCaller caller = new LimitedCaller();
        assertEq(caller.isValidSignature(address(owner), hash, sig, 90_000), MAGIC);
        assertEq(caller.isValidSignature(address(owner), hash, sig, 84_000), INVALID, "out of gas");
    }

    /// Only 40-byte keys have owners: a Safu 2.0.5 key (32 bytes) or any other length reverts.
    function test_factory_requiresN20Keys() public {
        bytes[4] memory wrong = [abi.encode(publicKey205(0)), bytes.concat(publicKey(0), hex"00"), new bytes(39), bytes("")];
        for (uint256 i = 0; i < wrong.length; ++i) {
            vm.expectRevert(bytes("Public key length"));
            factory.ownerOf(wrong[i]);
            vm.expectRevert(bytes("Public key length"));
            factory.deploy(wrong[i]);
        }
    }

    function test_factory_idempotentRegistry() public {
        bytes memory pk = publicKey(0);
        address predicted = factory.ownerOf(pk);
        assertFalse(factory.isSafuOwner(predicted));
        vm.expectEmit(address(factory));
        emit SafuOwnerFactory.OwnerDeployed(predicted, pk);
        assertEq(factory.deploy(pk), predicted);
        assertTrue(factory.isSafuOwner(predicted));

        vm.recordLogs();
        assertEq(factory.deploy(pk), predicted);
        assertEq(vm.getRecordedLogs().length, 0);

        // The same key deployed outside the factory is not a registered owner.
        (bytes20 pkSeed, bytes20 pkRoot) = halves(pk);
        assertFalse(factory.isSafuOwner(address(new SafuOwner(verifier, pkSeed, pkRoot))));
    }

    // ---------------------------------------------------------------- execTransaction

    function test_execute_2of3() public {
        address safe = address(createSafe(list(0, 1, 2), 2));
        assertOwners(safe, list(0, 1, 2));
        measureTransfer("2-of-3 (local)", safe, list(0, 2));
        assertEq(Safe(payable(safe)).nonce(), 1);
    }

    function test_execute_3of5() public {
        address safe = address(createSafe(list(0, 1, 2, 3, 4), 3));
        measureTransfer("3-of-5 (local)", safe, list(0, 3, 4));
    }

    function test_rejectsNonPQSignatures() public {
        uint256 eoaKey = 0xec;
        address eoa = vm.addr(eoaKey);
        factory.deploy(publicKey(0));
        (bytes20 pkSeed, bytes20 pkRoot) = halves(publicKey(1));
        address rogue = address(new SafuOwner(verifier, pkSeed, pkRoot));
        address[] memory owners = new address[](3);
        (owners[0], owners[1], owners[2]) = (ownerOf(0), eoa, rogue);
        address safe = createProxy(address(singleton), owners, 2, address(0), "");
        bytes32 hash = txHash(safe, RECIPIENT, 1, "", CALL);
        bytes memory pqSig = sign(0, keccak256(abi.encode(owners[0], hash)));

        (uint8 v, bytes32 r, bytes32 s) = vm.sign(eoaKey, hash);
        expectGS029(safe, owners[0], pqSig, abi.encodePacked(r, s, v), ""); // ECDSA
        (v, r, s) = vm.sign(eoaKey, keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", hash)));
        expectGS029(safe, owners[0], pqSig, abi.encodePacked(r, s, v + 4), ""); // eth_sign
        expectGS029(safe, owners[0], pqSig, abi.encodePacked(uint256(uint160(eoa)), hash, uint8(1)), ""); // approved hash
        bytes memory p256 = abi.encodePacked(uint256(uint160(eoa)), 162 + pqSig.length, uint8(2));
        expectGS029(safe, owners[0], pqSig, p256, new bytes(128)); // P-256

        // A valid leanSPHINCS signature from an owner contract that the factory did not deploy.
        address[] memory signers = new address[](2);
        bytes[] memory sigs = new bytes[](2);
        (signers[0], signers[1]) = (owners[0], rogue);
        (sigs[0], sigs[1]) = (pqSig, sign(1, keccak256(abi.encode(rogue, hash))));
        assertEq(SafuOwner(rogue).isValidSignature(hash, sigs[1]), MAGIC);
        bytes memory signatures = packContractSignatures(signers, sigs);
        vm.expectRevert(bytes("GS029"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
    }

    /// Two signatures: the PQ owner's and `second` (65 static bytes plus `secondData`).
    function expectGS029(address safe, address pqOwner, bytes memory pqSig, bytes memory second, bytes memory secondData) internal {
        bytes memory signatures =
            abi.encodePacked(uint256(uint160(pqOwner)), uint256(130), uint8(0), second, pqSig.length, pqSig, secondData);
        vm.expectRevert(bytes("GS029"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
    }

    /// Modules work as upstream: one enabled by a PQ-signed Safe transaction executes without owner signatures.
    function test_module_enabledByPQOwnersExecutes() public {
        address safe = address(createSafe(list(0), 1));
        address module = makeAddr("module");
        vm.prank(module);
        vm.expectRevert(bytes("GS104"));
        Safu(payable(safe)).execTransactionFromModule(RECIPIENT, 1, "", CALL);

        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("enableModule(address)", module), CALL));
        assertTrue(Safu(payable(safe)).isModuleEnabled(module));
        uint256 balance = RECIPIENT.balance;
        vm.prank(module);
        assertTrue(Safu(payable(safe)).execTransactionFromModule(RECIPIENT, 1, "", CALL));
        vm.prank(module);
        (bool ok, ) = Safu(payable(safe)).execTransactionFromModuleReturnData(RECIPIENT, 1, "", CALL);
        assertTrue(ok);
        assertEq(RECIPIENT.balance, balance + 2);
        assertEq(Safu(payable(safe)).nonce(), 1);
    }

    /// Enabling a module takes a PQ quorum: not a direct call, an ECDSA signature or fewer PQ signatures than the threshold.
    function test_module_enableRequiresPQQuorum() public {
        address safe = address(createSafe(list(0, 1, 2), 2));
        address module = makeAddr("module");
        bytes memory data = abi.encodeWithSignature("enableModule(address)", module);
        vm.prank(module);
        vm.expectRevert(bytes("GS031"));
        Safu(payable(safe)).enableModule(module);

        bytes32 hash = txHash(safe, safe, 0, data, CALL);
        bytes[] memory rejected = new bytes[](3);
        rejected[0] = ecdsaSignatures(list(0xa1, 0xa2), hash);
        rejected[1] = pqSignatures(list(0), hash); // below the threshold
        rejected[2] = pqSignatures(list(0, 3), hash); // 3 is not an owner
        for (uint256 i = 0; i < rejected.length; ++i) {
            vm.expectRevert(bytes("GS029"));
            execute(safe, safe, 0, data, CALL, rejected[i]);
        }
        assertFalse(Safu(payable(safe)).isModuleEnabled(module));

        assertTrue(execute(safe, safe, 0, data, CALL, pqSignatures(list(0, 2), hash)));
        assertTrue(Safu(payable(safe)).isModuleEnabled(module));
    }

    /// Modules and owners planted outside the linked lists by a setup initializer have no authority.
    function test_hiddenModuleAndOwnerRejected() public {
        address module = makeAddr("module");
        address hidden = factory.deploy(publicKey(9));
        address[] memory owners = new address[](3);
        (owners[0], owners[1], owners[2]) = (ownerOf(0), ownerOf(1), ownerOf(2));
        bytes memory data = abi.encodeCall(Planter.plant, (address(migration), publicKeys(list(0, 1, 2)), module, hidden));
        address safe = createProxy(address(singleton), owners, 2, address(new Planter()), data);
        assertOwners(safe, list(0, 1, 2));
        assertTrue(Safu(payable(safe)).isModuleEnabled(module));

        vm.prank(module);
        vm.expectRevert(bytes("GS104"));
        Safu(payable(safe)).execTransactionFromModule(RECIPIENT, 1, "", CALL);
        vm.prank(module);
        vm.expectRevert(bytes("GS104"));
        Safu(payable(safe)).execTransactionFromModuleReturnData(RECIPIENT, 1, "", CALL);

        bytes memory signatures = pqSignatures(list(0, 9), txHash(safe, RECIPIENT, 1, "", CALL));
        vm.expectRevert(bytes("GS026"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
        assertTrue(executePQ(safe, list(0, 2), RECIPIENT, 1, "", CALL));
    }

    /// A module planted unlinked on a legacy Safe survives migration in storage but cannot act on the Safu.
    function test_hiddenModuleSurvivingMigrationRejected() public {
        address[] memory eoas = new address[](2);
        (eoas[0], eoas[1]) = (vm.addr(0xa1), vm.addr(0xa2));
        address safe = createProxy(address(new Safe()), eoas, 2, address(0), "");
        address module = makeAddr("module");
        bytes memory plant = abi.encodeCall(Planter.plant, (address(0), new bytes[](0), module, address(0)));
        assertTrue(executeECDSA(safe, list(0xa1, 0xa2), address(new Planter()), 0, plant, DELEGATECALL));
        bytes memory data = abi.encodeCall(SafuMigration.migrate, (publicKeys(list(0, 1)), 1));
        assertTrue(executeECDSA(safe, list(0xa1, 0xa2), address(migration), 0, data, DELEGATECALL));
        assertMigrated(safe, list(0, 1), 1, true);

        vm.prank(module);
        vm.expectRevert(bytes("GS104"));
        Safu(payable(safe)).execTransactionFromModule(RECIPIENT, 1, "", CALL);
    }

    function test_replay() public {
        address safe = address(createSafe(list(0, 1, 2), 2));
        address other = address(createSafe(list(0, 1, 2), 2));
        bytes memory signatures = pqSignatures(list(0, 1), txHash(safe, RECIPIENT, 1, "", CALL));

        vm.expectRevert(bytes("GS024"));
        execute(other, RECIPIENT, 1, "", CALL, signatures);
        uint256 chainId = block.chainid;
        vm.chainId(chainId + 1);
        vm.expectRevert(bytes("GS024"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
        vm.chainId(chainId);

        assertTrue(execute(safe, RECIPIENT, 1, "", CALL, signatures));
        vm.expectRevert(bytes("GS024"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
    }

    // ---------------------------------------------------------------- ERC-1271, guards, batches

    function test_safeSignatureViaFallbackHandler() public {
        address safe = address(createSafe(list(0, 1, 2), 2));
        bytes32 dataHash = keccak256("message");
        bytes32 messageHash = handler.getMessageHashForSafe(Safe(payable(safe)), abi.encode(dataHash));
        bytes memory signatures = pqSignatures(list(1, 2), messageHash);
        assertEq(CompatibilityFallbackHandler(safe).isValidSignature(dataHash, signatures), MAGIC);
        vm.expectRevert(bytes("GS024"));
        CompatibilityFallbackHandler(safe).isValidSignature(keccak256("other"), signatures);
        bytes memory one = pqSignatures(list(1), messageHash);
        vm.expectRevert();
        CompatibilityFallbackHandler(safe).isValidSignature(dataHash, one);
    }

    function test_storedMessageApprovalsIgnored() public {
        address safe = address(createSafe(list(0, 1), 1));
        bytes32 dataHash = keccak256("message");
        bytes32 messageHash = handler.getMessageHashForSafe(Safe(payable(safe)), abi.encode(dataHash));
        bytes memory data = abi.encodeWithSignature("signMessage(bytes)", abi.encode(dataHash));
        assertTrue(executePQ(safe, list(0), SIGN_MESSAGE_LIB, 0, data, DELEGATECALL));
        assertEq(uint256(vm.load(safe, keccak256(abi.encode(messageHash, uint256(7))))), 1, "stored");
        assertEq(Safe(payable(safe)).signedMessages(messageHash), 0);
        vm.expectRevert(bytes("Hash not approved"));
        CompatibilityFallbackHandler(safe).isValidSignature(dataHash, "");
        assertEq(CompatibilityFallbackHandler(safe).isValidSignature(dataHash, pqSignatures(list(1), messageHash)), MAGIC);
    }

    /// One transaction guard, as in Safe v1.5.0: set by a Safe transaction, it checks each later one before and after,
    /// can block it (the nonce stays unused) and is removed with the zero address.
    function test_guard() public {
        address safe = address(createSafe(list(0), 1));
        CountingGuard guard = new CountingGuard();
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("setGuard(address)", address(guard)), CALL));
        assertEq(vm.load(safe, GUARD_STORAGE_SLOT), bytes32(uint256(uint160(address(guard)))));
        assertEq(guard.pre(), 0, "the setting tx runs no check");
        assertEq(guard.post(), 0, "the setting tx runs no check");

        assertTrue(executePQ(safe, list(0), RECIPIENT, 1, "", CALL));
        assertEq(guard.pre(), 1);
        assertEq(guard.post(), 1);
        guard.setBlocked(true);
        bytes memory signatures = pqSignatures(list(0), txHash(safe, RECIPIENT, 1, "", CALL));
        vm.expectRevert(bytes("Blocked by guard"));
        execute(safe, RECIPIENT, 1, "", CALL, signatures);
        assertEq(Safu(payable(safe)).nonce(), 2);

        guard.setBlocked(false);
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("setGuard(address)", address(0)), CALL));
        assertEq(vm.load(safe, GUARD_STORAGE_SLOT), bytes32(0));
        assertTrue(executePQ(safe, list(0), RECIPIENT, 1, "", CALL));
        assertEq(guard.pre(), 2, "removed");
        assertEq(guard.post(), 2, "removed");
    }

    /// One module guard, as in Safe v1.5.0: it checks module transactions before and after and can block them.
    function test_moduleGuard() public {
        address safe = address(createSafe(list(0), 1));
        address module = makeAddr("module");
        CountingGuard guard = new CountingGuard();
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("enableModule(address)", module), CALL));
        assertTrue(executePQ(safe, list(0), safe, 0, abi.encodeWithSignature("setModuleGuard(address)", address(guard)), CALL));
        assertEq(vm.load(safe, MODULE_GUARD_STORAGE_SLOT), bytes32(uint256(uint160(address(guard)))));

        vm.prank(module);
        assertTrue(Safu(payable(safe)).execTransactionFromModule(RECIPIENT, 1, "", CALL));
        assertTrue(executePQ(safe, list(0), RECIPIENT, 1, "", CALL));
        assertEq(guard.pre(), 1, "module txs only");
        assertEq(guard.post(), 1, "module txs only");
        guard.setBlocked(true);
        vm.prank(module);
        vm.expectRevert(bytes("Blocked by guard"));
        Safu(payable(safe)).execTransactionFromModule(RECIPIENT, 1, "", CALL);
    }

    /// Guards must report their interface (ERC-165), and Safu 2.0.5's guard lists are gone.
    function test_guards_onlyOneEach() public {
        address safe = address(createSafe(list(0), 1));
        vm.startPrank(safe);
        vm.expectRevert(bytes("GS300"));
        Safu(payable(safe)).setGuard(address(handler));
        vm.expectRevert(bytes("GS301"));
        Safu(payable(safe)).setModuleGuard(address(handler));
        address[] memory guards = new address[](1);
        guards[0] = address(new CountingGuard());
        (bool ok, ) = safe.call(abi.encodeWithSignature("setGuards(address[])", guards));
        assertFalse(ok, "setGuards");
        (ok, ) = safe.call(abi.encodeWithSignature("setModuleGuards(address[])", guards));
        assertFalse(ok, "setModuleGuards");
        vm.stopPrank();
    }

    function test_batchIsAllOrNothing() public {
        address safe = address(createSafe(list(0), 1));
        address bob = makeAddr("bob");
        bytes memory transfers = bytes.concat(subCall(RECIPIENT, 1, ""), subCall(bob, 2, ""));
        bytes memory batch = abi.encodeCall(MultiSendCallOnly.multiSend, (transfers));
        assertTrue(executePQ(safe, list(0), address(multiSendCallOnly), 0, batch, DELEGATECALL));
        assertEq(bob.balance, 2);

        batch = abi.encodeCall(MultiSendCallOnly.multiSend, (bytes.concat(transfers, subCall(address(new Reverter()), 0, hex"01"))));
        bytes memory signatures = pqSignatures(list(0), txHash(safe, address(multiSendCallOnly), 0, batch, DELEGATECALL));
        vm.expectRevert();
        execute(safe, address(multiSendCallOnly), 0, batch, DELEGATECALL, signatures);
        assertEq(bob.balance, 2);
        assertEq(Safu(payable(safe)).nonce(), 1);
    }

    function subCall(address to, uint256 value, bytes memory data) internal pure returns (bytes memory) {
        return abi.encodePacked(uint8(0), to, value, data.length, data);
    }
}
