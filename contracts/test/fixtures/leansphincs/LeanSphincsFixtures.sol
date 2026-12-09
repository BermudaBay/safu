// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {CommonBase} from "forge-std/Base.sol";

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

/// Reads the leanSPHINCS test vectors of leanVM pull request #1076 (23fc2ef) from test/fixtures/leansphincs.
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
