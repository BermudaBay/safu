// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base} from "./Base.sol";
import {SafuOwner as LegacySafuOwner} from "./legacy/SafuOwner.sol";
import {SafuOwnerFactory as LegacySafuOwnerFactory} from "./legacy/SafuOwnerFactory.sol";

/// The sources in test/legacy rebuild Safu 2.0.4's verifier, its owner factory and every earlier factory's owner.
contract LegacyTest is Base {
    bytes4 internal constant MAGIC = 0x1626ba7e;
    bytes4 internal constant INVALID = 0xffffffff;
    bytes32 internal constant LEGACY_OWNER_CREATION_CODE_HASH = 0x79c0aa08b298fdb712400909abd84a71a489e8a913184e1344d2a15ff055daa9;
    address internal constant VERIFIER_200 = 0x4de6526D75064ecC8FbCDB26a06B3E4473edEd61;
    address internal constant FACTORY_203 = 0xe65c2c0a34333606e3389BC2Db03D07f6FC8c701;

    function setUp() public {
        deployAll();
        deployFactory204();
    }

    function test_legacyVerifierIsCanonical() public view {
        assertEq(VERIFIER_204.codehash, 0x6c2b0c059f2c5ee26a170e4f8c3f96afdc2fc269867abe5b7ea5ebeb56ead67d);
        assertEq(VERIFIER_204.code.length, 3229);
    }

    function test_legacyFactoryIsTheFactoryOfSafu203And204() public pure {
        bytes memory code = type(LegacySafuOwnerFactory).creationCode;
        assertEq(vm.computeCreate2Address(0, keccak256(bytes.concat(code, abi.encode(VERIFIER_200))), ARACHNID), FACTORY_203);
        assertEq(vm.computeCreate2Address(0, keccak256(bytes.concat(code, abi.encode(VERIFIER_204))), ARACHNID), address(FACTORY_204));
    }

    function test_legacyOwnerCreationCodeIsFrozen() public {
        assertEq(keccak256(type(LegacySafuOwner).creationCode), LEGACY_OWNER_CREATION_CODE_HASH);
        assertEq(keccak256(vm.getCode("test/legacy/SafuOwner.sol:SafuOwner")), LEGACY_OWNER_CREATION_CODE_HASH);
        bytes32 pk = legacyPublicKey(0);
        bytes memory initCode = bytes.concat(type(LegacySafuOwner).creationCode, abi.encode(VERIFIER_204, pk));
        assertEq(FACTORY_204.ownerOf(pk), vm.computeCreate2Address(0, keccak256(initCode), address(FACTORY_204)));
    }

    function test_legacyOwnerValidatesLegacySignaturesOnly() public {
        bytes32 pk = legacyPublicKey(0);
        LegacySafuOwner owner = LegacySafuOwner(FACTORY_204.deploy(pk));
        assertEq(owner.VERIFIER(), VERIFIER_204);
        assertEq(owner.PK_ROOT(), bytes32(bytes16(pk)));
        assertEq(owner.PK_SEED(), pk << 128);
        bytes32 hash = keccak256("message");
        bytes32 digest = keccak256(abi.encode(address(owner), hash));
        assertEq(owner.isValidSignature(hash, legacySign(0, digest)), MAGIC);
        assertEq(owner.isValidSignature(hash, sign(0, digest)), INVALID);
        assertEq(owner.isValidSignature(hash, legacySign(1, digest)), INVALID);
    }
}
