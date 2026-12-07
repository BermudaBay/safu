// SPDX-License-Identifier: LGPL-3.0-only
pragma solidity 0.8.39;

import {CommonBase} from "forge-std/Base.sol";

struct KeyGenCase {
    string name;
    bytes seed;
    bool rejected;
    bytes publicKey;
}

struct SignCase {
    string name;
    bytes seed;
    bytes message;
    bool rejected;
    bytes signature;
}

struct VerifyCase {
    string name;
    bytes publicKey;
    bytes message;
    bytes signature;
    bool rejected;
    bool verifies;
}

struct KnownAnswer {
    bytes seed;
    bytes message;
    bytes publicKey;
    bytes signature;
}

/// Reads the leanSPHINCS test vectors of leanVM b813e67 (EthLib c4474ed) from test/fixtures/leansphincs.
abstract contract LeanSphincsFixtures is CommonBase {
    string private constant DIRECTORY = "test/fixtures/leansphincs/";

    function keyGenCases() internal view returns (KeyGenCase[] memory) {
        return abi.decode(
            vm.parseJsonTypeArray(
                vm.readFile(string.concat(DIRECTORY, "key_gen.json")),
                ".cases",
                "KeyGenCase(string name,bytes seed,bool rejected,bytes publicKey)"
            ),
            (KeyGenCase[])
        );
    }

    function signCases() internal view returns (SignCase[] memory) {
        return abi.decode(
            vm.parseJsonTypeArray(
                vm.readFile(string.concat(DIRECTORY, "sign.json")),
                ".cases",
                "SignCase(string name,bytes seed,bytes message,bool rejected,bytes signature)"
            ),
            (SignCase[])
        );
    }

    function verifyCases() internal view returns (VerifyCase[] memory) {
        return abi.decode(
            vm.parseJsonTypeArray(
                vm.readFile(string.concat(DIRECTORY, "verify.json")),
                ".cases",
                "VerifyCase(string name,bytes publicKey,bytes message,bytes signature,bool rejected,bool verifies)"
            ),
            (VerifyCase[])
        );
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
}
