// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base} from "./Base.sol";
import {Safu as Safu205} from "./legacy/v2.0.5/Safu.sol";
import {SafuMigration as SafuMigration205} from "./legacy/v2.0.5/SafuMigration.sol";
import {SafuOwner as SafuOwner205} from "./legacy/v2.0.5/SafuOwner.sol";
import {SafuOwnerFactory as SafuOwnerFactory205} from "./legacy/v2.0.5/SafuOwnerFactory.sol";

/// The sources in test/legacy/v2.0.5 rebuild Safu 2.0.5, whose payloads test/fixtures/deployments-2.0.5.json holds.
/// The rebuild checks need the compiler settings of 2.0.5 (solc 0.8.39, foundry.toml).
contract LegacyTest is Base {
    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant INVALID = 0xffffffff;

    function setUp() public {
        deployAll();
        deploy205();
    }

    /// Each payload is salt 0 followed by the creation code the frozen source compiles to, with its constructor arguments.
    function test_sourcesRebuildThePayloads() public view {
        bytes[4] memory initCodes = [
            vm.getCode("test/legacy/v2.0.5/verifier/LeanSphincsVerifier.sol:LeanSphincsVerifier"),
            bytes.concat(type(SafuOwnerFactory205).creationCode, abi.encode(VERIFIER_205)),
            bytes.concat(type(Safu205).creationCode, abi.encode(FACTORY_205)),
            bytes.concat(type(SafuMigration205).creationCode, abi.encode(SAFU_205, FACTORY_205, COMPATIBILITY_FALLBACK_HANDLER))
        ];
        string memory json = vm.readFile("test/fixtures/deployments-2.0.5.json");
        for (uint256 i = 0; i < 4; ++i) {
            string memory key = string.concat("$[", vm.toString(i + 7), "]");
            bytes memory payload = vm.parseJsonBytes(json, string.concat(key, ".data"));
            assertEq(keccak256(payload), keccak256(bytes.concat(bytes32(0), initCodes[i])), vm.parseJsonString(json, string.concat(key, ".name")));
        }
    }

    /// The 2.0.5 factory derives its owners from the frozen SafuOwner's creation code, which the SDK holds for 2.0.5.
    function test_ownerCreationCode() public {
        bytes32 pk = publicKey205(0);
        bytes memory initCode = bytes.concat(type(SafuOwner205).creationCode, abi.encode(VERIFIER_205, pk));
        assertEq(FACTORY_205.ownerOf(pk), vm.computeCreate2Address(0, keccak256(initCode), address(FACTORY_205)));
        assertEq(FACTORY_205.deploy(pk), FACTORY_205.ownerOf(pk));
    }

    /// A 2.0.5 owner takes n16 signatures of its own key over the 32-byte digest only.
    function test_owner205ValidatesN16SignaturesOnly() public {
        bytes32 pk = publicKey205(0);
        SafuOwner205 owner = SafuOwner205(FACTORY_205.deploy(pk));
        assertEq(owner.VERIFIER(), VERIFIER_205);
        assertEq(owner.PUBLIC_KEY(), pk);
        bytes32 hash = keccak256("message");
        bytes32 digest = keccak256(abi.encode(address(owner), hash));
        bytes memory sig = sign205(0, digest);
        assertEq(sig.length, 7740);
        assertEq(owner.isValidSignature(hash, sig), MAGIC);
        assertEq(owner.isValidSignature(hash, sign(0, digest)), INVALID, "n18 signature of the same seed");
        assertEq(owner.isValidSignature(hash, sign205(1, digest)), INVALID, "other key");
        assertEq(owner.isValidSignature(bytes32(0), sig), INVALID, "wrong hash");
    }
}
