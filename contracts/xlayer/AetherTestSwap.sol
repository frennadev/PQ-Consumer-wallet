// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title AetherTestSwap
/// @notice Testnet-only OKB <-> tUSD venue so a post-quantum account can run a real swap
///         on X Layer testnet, which has no Uniswap deployment.
contract AetherTestToken {
    string public name = "Aether Test USD";
    string public symbol = "tUSD";
    uint8 public decimals = 6;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);

    function mint(address to, uint256 amount) external {
        totalSupply += amount;
        balanceOf[to] += amount;
        emit Transfer(address(0), to, amount);
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        return _transfer(msg.sender, to, amount);
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) allowance[from][msg.sender] = allowed - amount;
        return _transfer(from, to, amount);
    }

    function _transfer(address from, address to, uint256 amount) internal returns (bool) {
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
        return true;
    }
}

contract AetherTestSwap {
    AetherTestToken public immutable token;
    uint256 public immutable rate; // tUSD units (6 decimals) per 1 OKB

    event Swapped(address indexed buyer, uint256 okbIn, uint256 tokenOut);

    constructor(AetherTestToken token_, uint256 rate_) {
        token = token_;
        rate = rate_;
    }

    function quoteOkbToToken(uint256 okbIn) public view returns (uint256) {
        return okbIn * rate / 1 ether;
    }

    function swapOkbForToken(uint256 minOut) external payable returns (uint256 out) {
        out = quoteOkbToToken(msg.value);
        require(out >= minOut, "slippage");
        require(token.transfer(msg.sender, out), "transfer");
        emit Swapped(msg.sender, msg.value, out);
    }
}
