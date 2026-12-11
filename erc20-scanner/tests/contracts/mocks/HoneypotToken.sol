// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PairToken} from "./PairToken.sol";

/// @notice Classic honeypot: buys work, sells revert.
contract HoneypotToken is PairToken {
    bool public sellBlocked = true;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply_)
        PairToken(name_, symbol_, decimals_, initialSupply_)
    {}

    function setSellBlocked(bool blocked) external onlyOwner {
        sellBlocked = blocked;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        if (sellBlocked && _isSell(from, to) && !isExcludedFromFees[from]) {
            revert("HONEYPOT_SELL_BLOCKED");
        }
        super._transfer(from, to, amount);
    }
}
