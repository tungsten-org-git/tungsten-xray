// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PairToken} from "./PairToken.sol";

/// @notice Blacklist and per-block sell cooldown token. The cooldown traps a
/// second sell from the same wallet inside one block.
contract CooldownToken is PairToken {
    mapping(address => bool) public blacklisted;
    mapping(address => uint256) public lastSellBlock;
    uint256 public cooldownBlocks = 1;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply_)
        PairToken(name_, symbol_, decimals_, initialSupply_)
    {}

    function setBlacklist(address account, bool blocked) external onlyOwner {
        blacklisted[account] = blocked;
    }

    function setCooldownBlocks(uint256 blocks) external onlyOwner {
        require(blocks <= 1000, "COOLDOWN_TOO_LONG");
        cooldownBlocks = blocks;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        require(!blacklisted[from] && !blacklisted[to], "BLACKLISTED");

        bool sell = _isSell(from, to) && !isExcludedFromFees[from];
        if (sell && lastSellBlock[from] != 0) {
            require(block.number >= lastSellBlock[from] + cooldownBlocks, "COOLDOWN");
        }
        if (sell) {
            lastSellBlock[from] = block.number;
        }
        super._transfer(from, to, amount);
    }
}
