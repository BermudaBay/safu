// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {Base, Safe} from "../Base.sol";
import {SafuMigration} from "../../src/SafuMigration.sol";
import {SafuOwnerFactory} from "../../src/SafuOwnerFactory.sol";
import {SafuOwner as LegacySafuOwner} from "../legacy/SafuOwner.sol";

/// Runs against a recent fork of a chain with the earlier safu deployments (Ethereum or Gnosis):
/// forge test --match-path test/fork/Upgrade.t.sol --fork-url <rpc>
contract UpgradeTest is Base {
    address internal constant SAFE_PQ_150 = 0x1D87fA8a8bf165085564657F8171e66F3a7D3372;
    address internal constant MIGRATION_150 = 0x1d05671880b35a9dc84a6fC7a3eD068A3Ef7108A;
    address internal constant SAFU_200 = 0x0c7B3613fF8Db23e0dDf72f88c57D32F0aDb7446;
    address internal constant MIGRATION_200 = 0x82728012066881F43D3a2baD1F7CCB65b5D9C12D;
    address internal constant SAFU_201 = 0xb1a7D2b99Bf3dfBAa15c2E754006DCb378920F95;
    address internal constant MIGRATION_201 = 0xD7854177F817d6D069B283a0Ff710703a99eE34F;
    address internal constant SAFU_202 = 0x0cC240b9cFe118c6383c9224eC9Ba9B85dd7D77E;
    address internal constant MIGRATION_202 = 0x8d792A9C57bAc005d4078BdD6A4fF4D97BFF8960;
    address internal constant SAFU_203 = 0xd9Bf4D5C9c596a1e53D83C923ACaA4ba9e264243;
    address internal constant MIGRATION_203 = 0x69202444C941195b3750E134eb8253662cA35BD7;
    address internal constant SAFU_204 = 0x8a9730cf19808ab004759F6f14139C87b48C40DA;
    address internal constant MIGRATION_204 = 0xd76761422A02958848370e17664a1e1ccA884046;
    /// The owner factory of SafePQ 1.5.0 and Safu 2.0.0 to 2.0.2.
    SafuOwnerFactory internal constant EARLIER_FACTORY = SafuOwnerFactory(0x7721d84A589eA0587D7139Ea99d034e2a0BF7359);
    /// The owner factory of Safu 2.0.3 (owners on the earlier verifier).
    SafuOwnerFactory internal constant FACTORY_203 = SafuOwnerFactory(0xe65c2c0a34333606e3389BC2Db03D07f6FC8c701);

    function setUp() public {
        vm.skip(SAFE_PQ_150.code.length == 0 || SAFU_200.code.length == 0, "earlier deployments not on this chain");
        deployAll();
    }

    /// Every earlier factory derives its owners from the legacy SafuOwner creation code the SDK holds.
    function test_earlierFactoriesDeployTheLegacyOwner() public {
        vm.skip(address(FACTORY_204).code.length == 0, "Safu 2.0.4 not on this chain");
        deployFactory204();
        SafuOwnerFactory[3] memory earlier = [EARLIER_FACTORY, FACTORY_203, FACTORY_204];
        bytes32 pk = legacyPublicKey(0);
        for (uint256 i = 0; i < earlier.length; ++i) {
            bytes memory initCode = bytes.concat(type(LegacySafuOwner).creationCode, abi.encode(earlier[i].VERIFIER(), pk));
            address owner = vm.computeCreate2Address(0, keccak256(initCode), address(earlier[i]));
            assertEq(earlier[i].ownerOf(pk), owner);
            assertEq(earlier[i].deploy(pk), owner);
            assertEq(LegacySafuOwner(owner).VERIFIER(), earlier[i].VERIFIER());
        }
    }

    function test_upgradeFromDeployedSafePQ150() public {
        upgrade(SAFE_PQ_150, MIGRATION_150, "1.5.0", EARLIER_FACTORY);
    }

    function test_upgradeFromDeployedSafu200() public {
        upgrade(SAFU_200, MIGRATION_200, "2.0.0", EARLIER_FACTORY);
    }

    function test_upgradeFromDeployedSafu201() public {
        vm.skip(SAFU_201.code.length == 0, "Safu 2.0.1 not on this chain");
        upgrade(SAFU_201, MIGRATION_201, "2.0.1", EARLIER_FACTORY);
    }

    function test_upgradeFromDeployedSafu202() public {
        vm.skip(SAFU_202.code.length == 0, "Safu 2.0.2 not on this chain");
        upgrade(SAFU_202, MIGRATION_202, "2.0.2", EARLIER_FACTORY);
    }

    function test_upgradeFromDeployedSafu203() public {
        vm.skip(SAFU_203.code.length == 0, "Safu 2.0.3 not on this chain");
        upgrade(SAFU_203, MIGRATION_203, "2.0.3", FACTORY_203);
    }

    function test_upgradeFromDeployedSafu204() public {
        vm.skip(SAFU_204.code.length == 0, "Safu 2.0.4 not on this chain");
        upgrade(SAFU_204, MIGRATION_204, "2.0.4", FACTORY_204);
    }

    /// A Safe created on a deployed earlier singleton moves to the current Safu by migrate with its owners' leanVM keys and
    /// its threshold, signed by the legacy owners of the earlier factory, which the current factory's owners replace.
    function upgrade(address previous, address previousMigration, string memory version, SafuOwnerFactory earlier) internal {
        assertEq(Safe(payable(previous)).VERSION(), version);
        assertTrue(address(singleton) != previous && address(migration) != previousMigration, "new deployment");
        assertTrue(address(factory) != address(earlier), "new factory");
        address[] memory owners = new address[](2);
        (owners[0], owners[1]) = (ownerOf(earlier, 0), ownerOf(earlier, 1));
        address safe = createProxy(previous, owners, 2, previousMigration, abi.encodeCall(SafuMigration.deployOwners, (publicKeys(earlier, list(0, 1)))));
        assertEq(Safe(payable(safe)).VERSION(), version);

        bytes memory data = abi.encodeCall(SafuMigration.migrate, (publicKeys(list(0, 1)), 2));
        assertTrue(executePQ(earlier, safe, list(0, 1), address(migration), 0, data, DELEGATECALL));
        assertMigrated(safe, list(0, 1), 2, true);
        assertTrue(executePQ(safe, list(1, 0), RECIPIENT, 1, "", CALL), "PQ owners still sign");
    }
}
