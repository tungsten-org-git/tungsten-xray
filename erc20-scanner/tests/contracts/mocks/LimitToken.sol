// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

import {PairToken} from "./PairToken.sol";

/// @notice Enforces a maximum transaction size on buys and sells. Used to test
/// the size-ladder probe and the limit reason classifier.
contract LimitToken is PairToken {
    uint256 public maxTxAmount;

    constructor(string memory name_, string memory symbol_, uint8 decimals_, uint256 initialSupply_)
        PairToken(name_, symbol_, decimals_, initialSupply_)
    {
        maxTxAmount = type(uint256).max;
    }

    function setMaxTxAmount(uint256 amount) external onlyOwner {
        maxTxAmount = amount;
    }

    function _transfer(address from, address to, uint256 amount) internal override {
        if ((_isBuy(from, to) || _isSell(from, to)) && !isExcludedFromFees[from] && amount > maxTxAmount) {
            revert("MAX_TX_EXCEEDED");
        }
        super._transfer(from, to, amount);
    }
}
