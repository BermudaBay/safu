// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {CommonBase} from "forge-std/Base.sol";
import {ILeanSphincsVerifier} from "../../../src/verifier/ILeanSphincsVerifier.sol";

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

/// Reads the leanSPHINCS test vectors of leanVM pull request #1076 (d0eafcd) from test/fixtures/leansphincs.
abstract contract LeanSphincsFixtures is CommonBase {
    string private constant DIRECTORY = "test/fixtures/leansphincs/";

    function knownAnswer() internal view returns (KnownAnswer memory) {
        return abi.decode(
            vm.parseJsonType(
                vm.readFile(string.concat(DIRECTORY, "known_answer.json")),
                "KnownAnswer(bytes seed,bytes message,bytes publicKey,bytes signature)"
            ),
            (KnownAnswer)
        );
    }

    /// The calldata of ILeanSphincsVerifier.verify for a 36-byte public key PK.seed ‖ PK.root and a 36-byte message.
    function verifyCalldata(bytes memory publicKey, bytes memory message, bytes memory sig)
        internal
        pure
        returns (bytes memory)
    {
        require(publicKey.length == 36 && message.length == 36, "a 36-byte public key and message");
        return abi.encodeCall(
            ILeanSphincsVerifier.verify,
            (word(publicKey, 0, 18), word(publicKey, 18, 18), word(message, 0, 32), word(message, 32, 4), sig)
        );
    }

    /// The bytes [start, start + length) of data at the start of a word, the rest zero.
    function word(bytes memory data, uint256 start, uint256 length) internal pure returns (bytes32 value) {
        require(length <= 32 && start + length <= data.length, "inside data");
        assembly {
            value := mload(add(add(data, 32), start))
        }
        if (length < 32) value &= ~bytes32(type(uint256).max >> (8 * length));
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
