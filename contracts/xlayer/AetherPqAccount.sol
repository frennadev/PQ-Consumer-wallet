// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AetherPqAccount
/// @notice X Layer account controlled only by an ML-DSA-65 key. The chain precompile
///         at 0x786c617965720000000000000000000000000100 checks every signature.
///         Anyone may submit a signed call and pay the gas. There is no admin,
///         no upgrade path, and no ECDSA fallback.
contract AetherPqAccount {
    address public constant ML_DSA_PRECOMPILE = 0x786C617965720000000000000000000000000100;
    address public constant ENTRY_POINT = 0x0000000071727De22E5E9d8BAf0edAc6f37da032;

    uint256 public constant PK_LEN = 1952;
    uint256 public constant SIG_LEN = 3309;

    bytes32 public constant DOMAIN = keccak256("AetherPqAccount.v1");

    bytes public publicKey;
    uint256 public nonce;

    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    struct PackedUserOperation {
        address sender;
        uint256 nonce;
        bytes initCode;
        bytes callData;
        bytes32 accountGasLimits;
        uint256 preVerificationGas;
        bytes32 gasFees;
        bytes paymasterAndData;
        bytes signature;
    }

    event Executed(uint256 indexed nonce, bytes32 indexed digest, address indexed submitter);
    event Received(address indexed from, uint256 amount);

    error BadKey();
    error AlreadyInitialized();
    error NotEntryPoint();
    error BadNonce();
    error BadSignature();
    error CallFailed(uint256 index);
    error PrecompileFailed();

    constructor(bytes memory publicKey_) {
        _setKey(publicKey_);
    }

    receive() external payable {
        emit Received(msg.sender, msg.value);
    }

    /// @notice CREATE2 accounts are constructed with the key. A plain deploy can set it once.
    function initialize(bytes calldata publicKey_) external {
        if (publicKey.length != 0) revert AlreadyInitialized();
        _setKey(publicKey_);
    }

    function digestOf(Call[] calldata calls, uint256 nonce_) public view returns (bytes32) {
        return keccak256(abi.encode(DOMAIN, block.chainid, address(this), nonce_, keccak256(abi.encode(calls))));
    }

    /// @notice Run calls authorized by ML-DSA-65. The submitter pays gas; a relayer can be that submitter.
    function executeSigned(Call[] calldata calls, uint256 nonce_, bytes calldata signature) external payable returns (bytes[] memory results) {
        if (nonce_ != nonce) revert BadNonce();
        bytes32 digest = digestOf(calls, nonce_);
        if (!_verify(digest, signature)) revert BadSignature();
        nonce = nonce_ + 1;
        results = _run(calls);
        emit Executed(nonce_, digest, msg.sender);
    }

    /// @notice ERC-4337 v0.7 validation. The userOp hash already binds chain id, sender and nonce.
    function validateUserOp(PackedUserOperation calldata userOp, bytes32 userOpHash, uint256 missingAccountFunds)
        external
        returns (uint256 validationData)
    {
        if (msg.sender != ENTRY_POINT) revert NotEntryPoint();
        bool ok = userOp.nonce == nonce && userOp.signature.length == SIG_LEN && _verify(userOpHash, userOp.signature);
        if (ok) nonce = nonce + 1;
        if (missingAccountFunds > 0) {
            (bool paid,) = payable(msg.sender).call{value: missingAccountFunds}("");
            paid;
        }
        // 0 = success, 1 = signature failure (SIG_VALIDATION_FAILED).
        return ok ? 0 : 1;
    }

    function execute(address target, uint256 value, bytes calldata data) external payable returns (bytes memory) {
        if (msg.sender != ENTRY_POINT && msg.sender != address(this)) revert NotEntryPoint();
        (bool ok, bytes memory result) = target.call{value: value}(data);
        if (!ok) revert CallFailed(0);
        return result;
    }

    function executeBatch(Call[] calldata calls) external payable returns (bytes[] memory) {
        if (msg.sender != ENTRY_POINT && msg.sender != address(this)) revert NotEntryPoint();
        return _run(calls);
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        if (signature.length == SIG_LEN && _verify(hash, signature)) return 0x1626ba7e;
        return 0xffffffff;
    }

    function _setKey(bytes memory publicKey_) internal {
        if (publicKey_.length != PK_LEN) revert BadKey();
        publicKey = publicKey_;
    }

    function _verify(bytes32 digest, bytes calldata signature) internal view returns (bool) {
        if (publicKey.length != PK_LEN || signature.length != SIG_LEN) return false;
        bytes memory input = abi.encodePacked(publicKey, signature, digest);
        (bool ok, bytes memory output) = ML_DSA_PRECOMPILE.staticcall(input);
        if (!ok || output.length != 32) revert PrecompileFailed();
        return abi.decode(output, (uint256)) == 1;
    }

    function _run(Call[] calldata calls) internal returns (bytes[] memory results) {
        results = new bytes[](calls.length);
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok, bytes memory result) = calls[i].target.call{value: calls[i].value}(calls[i].data);
            if (!ok) revert CallFailed(i);
            results[i] = result;
        }
    }
}
