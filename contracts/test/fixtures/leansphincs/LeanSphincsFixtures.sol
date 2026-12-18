// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {CommonBase} from "forge-std/Base.sol";
import {ILeanSphincs} from "../../../lean-sphincs/src/ILeanSphincs.sol";
import {LeanSphincs} from "../../../lean-sphincs/src/LeanSphincs.sol";

// Safu's verifier: ethereum/lean-sphincs' creation code (lean-sphincs/PINNED), deployed as is.
string constant VERIFIER_INIT_CODE = "lean-sphincs/bytecode/leansphincs_initcode.hex";

struct KnownAnswer {
    bytes seed;
    bytes message;
    bytes publicKey;
    bytes signature;
}

struct RejectCase {
    string name;
    bytes publicKey;
    bytes message;
    bytes signature;
}

/// Reads the leanSPHINCS test vectors of Safu's n20 signer (README.md) from test/fixtures/leansphincs.
abstract contract LeanSphincsFixtures is CommonBase {
    string private constant DIRECTORY = "test/fixtures/leansphincs/";

    /// A new verifier from VERIFIER_INIT_CODE, checked by its runtime codehash.
    function deployVerifier() internal returns (ILeanSphincs) {
        bytes memory initCode = vm.parseBytes(vm.readFile(VERIFIER_INIT_CODE));
        address deployed;
        assembly ("memory-safe") {
            deployed := create(0, add(initCode, 0x20), mload(initCode))
        }
        return LeanSphincs.requireValidVerifier(deployed);
    }

    function knownAnswer() internal view returns (KnownAnswer memory) {
        return abi.decode(
            vm.parseJsonType(
                vm.readFile(string.concat(DIRECTORY, "known_answer.json")),
                "KnownAnswer(bytes seed,bytes message,bytes publicKey,bytes signature)"
            ),
            (KnownAnswer)
        );
    }

    /// The calldata of ILeanSphincs.verify, canonical as any typed call's.
    function verifyCalldata(bytes memory publicKey, bytes memory message, bytes memory sig)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeCall(ILeanSphincs.verify, (publicKey, message, sig));
    }

    function rejectCases() internal view returns (RejectCase[] memory) {
        return abi.decode(
            vm.parseJsonTypeArray(
                vm.readFile(string.concat(DIRECTORY, "rejects.json")),
                ".cases",
                "RejectCase(string name,bytes publicKey,bytes message,bytes signature)"
            ),
            (RejectCase[])
        );
    }
}
