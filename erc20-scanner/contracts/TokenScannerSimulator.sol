// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IERC20Minimal {
    function balanceOf(address account) external view returns (uint256);
    function allowance(address owner, address spender) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
}

interface IWETHMinimal is IERC20Minimal {
    function withdraw(uint256 amount) external;
}

interface IUniswapV2RouterMinimal {
    function getAmountsOut(uint256 amountIn, address[] calldata path)
        external
        view
        returns (uint256[] memory amounts);

    function swapExactETHForTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts);

    function swapExactTokensForETH(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);

    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external;
}

interface IAerodromeRouterMinimal {
    struct Route {
        address from;
        address to;
        bool stable;
        address factory;
    }

    function getAmountsOut(uint256 amountIn, Route[] calldata routes)
        external
        view
        returns (uint256[] memory amounts);

    function swapExactETHForTokens(uint256 amountOutMin, Route[] calldata routes, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts);

    function swapExactTokensForETH(
        uint256 amountIn,
        uint256 amountOutMin,
        Route[] calldata routes,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);

    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        Route[] calldata routes,
        address to,
        uint256 deadline
    ) external;
}

interface ISlipstreamRouterMinimal {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        int24 tickSpacing;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

interface ISlipstreamQuoterV2Minimal {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        int24 tickSpacing;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams calldata params)
        external
        returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate);
}

interface ISwapRouter02Minimal {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

interface IQuoterV2Minimal {
    struct QuoteExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint256 amountIn;
        uint24 fee;
        uint160 sqrtPriceLimitX96;
    }

    function quoteExactInputSingle(QuoteExactInputSingleParams calldata params)
        external
        returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate);
}

/// @title Atomic buy/approve/transfer/sell simulator.
/// @notice This contract is normally injected at a disposable address with an
/// `eth_call` state override. It performs a complete trade lifecycle in one
/// call and returns measured amounts instead of reverting the whole probe when a
/// single leg fails. That lets the scanner distinguish a buy block, an approval
/// block, a transfer block and a sell block.
contract TokenScannerSimulator {
    struct Result {
        bool buyOk;
        uint256 expectedBuy;
        uint256 bought;
        bool approveOk;
        string approveError;
        bool transferOk;
        uint256 transferRequested;
        uint256 transferReceived;
        bool sellOk;
        bool sellReverted;
        uint256 sellAmount;
        uint256 expectedSell;
        uint256 received;
        string buyError;
        string transferError;
        string sellError;
        bytes buyRevertData;
        bytes approveRevertData;
        bytes transferRevertData;
        bytes sellRevertData;
    }

    receive() external payable {}

    /// @notice Uniswap V2 lifecycle: ETH -> token -> transfer probe -> token -> ETH.
    function v2Lifecycle(
        address router,
        address token,
        address[] calldata buyPath,
        address[] calldata sellPath,
        uint256 amountIn,
        address transferRecipient,
        uint256 transferRequested
    ) external payable returns (Result memory result) {
        _buyV2(router, token, amountIn, buyPath, result);
        if (!result.buyOk) {
            return result;
        }

        (result.approveOk, result.approveError, result.approveRevertData) =
            _approveToken(token, router, result.bought);
        if (!result.approveOk) {
            return result;
        }

        _transferProbe(token, transferRecipient, transferRequested, result);
        _sellV2(router, token, sellPath, result);
    }

    /// @notice Uniswap V3 lifecycle through SwapRouter02 and QuoterV2.
    function v3Lifecycle(
        address router,
        address quoter,
        address weth,
        address token,
        uint24 fee,
        uint256 amountIn,
        address transferRecipient,
        uint256 transferRequested
    ) external payable returns (Result memory result) {
        _buyV3(router, quoter, weth, token, fee, amountIn, result);
        if (!result.buyOk) {
            return result;
        }

        (result.approveOk, result.approveError, result.approveRevertData) =
            _approveToken(token, router, result.bought);
        if (!result.approveOk) {
            return result;
        }

        _transferProbe(token, transferRecipient, transferRequested, result);
        _sellV3(router, quoter, weth, token, fee, result);
    }

    /// @notice Aerodrome V2 lifecycle using stable/volatile Route tuples.
    function aerodromeLifecycle(
        address router,
        address token,
        IAerodromeRouterMinimal.Route[] calldata buyRoutes,
        IAerodromeRouterMinimal.Route[] calldata sellRoutes,
        uint256 amountIn,
        address transferRecipient,
        uint256 transferRequested
    ) external payable returns (Result memory result) {
        _buyAerodrome(router, token, amountIn, buyRoutes, result);
        if (!result.buyOk) {
            return result;
        }

        (result.approveOk, result.approveError, result.approveRevertData) =
            _approveToken(token, router, result.bought);
        if (!result.approveOk) {
            return result;
        }

        _transferProbe(token, transferRecipient, transferRequested, result);
        _sellAerodrome(router, token, sellRoutes, result);
    }

    /// @notice Slipstream V3 lifecycle with tick spacing instead of a fee tier.
    function slipstreamLifecycle(
        address router,
        address quoter,
        address weth,
        address token,
        int24 tickSpacing,
        uint256 amountIn,
        address transferRecipient,
        uint256 transferRequested
    ) external payable returns (Result memory result) {
        _buySlipstream(router, quoter, weth, token, tickSpacing, amountIn, result);
        if (!result.buyOk) {
            return result;
        }

        (result.approveOk, result.approveError, result.approveRevertData) =
            _approveToken(token, router, result.bought);
        if (!result.approveOk) {
            return result;
        }

        _transferProbe(token, transferRecipient, transferRequested, result);
        _sellSlipstream(router, quoter, weth, token, tickSpacing, result);
    }

    function _buyV2(
        address router,
        address token,
        uint256 amountIn,
        address[] memory path,
        Result memory result
    ) internal {
        try IUniswapV2RouterMinimal(router).getAmountsOut(amountIn, path) returns (uint256[] memory amounts) {
            if (amounts.length >= 2) {
                result.expectedBuy = amounts[amounts.length - 1];
            } else {
                result.buyError = "unexpected quote length";
                return;
            }
        } catch {
            result.buyError = "V2 quote reverted";
            return;
        }

        try IUniswapV2RouterMinimal(router).swapExactETHForTokens{value: amountIn}(
            0, path, address(this), block.timestamp
        ) returns (uint256[] memory) {
            try IERC20Minimal(token).balanceOf(address(this)) returns (uint256 balance) {
                result.bought = balance;
                result.buyOk = balance > 0;
                if (!result.buyOk) {
                    result.buyError = "buy produced zero tokens";
                }
            } catch {
                result.buyError = "balanceOf reverted after buy";
            }
        } catch Error(string memory reason) {
            result.buyError = reason;
        } catch (bytes memory data) {
            result.buyError = "buy reverted";
            result.buyRevertData = data;
        }
    }

    function _sellV2(
        address router,
        address token,
        address[] memory path,
        Result memory result
    ) internal {
        uint256 sellAmount;
        try IERC20Minimal(token).balanceOf(address(this)) returns (uint256 balance) {
            sellAmount = balance;
        } catch {
            result.sellError = "balanceOf reverted before sell";
            return;
        }
        if (sellAmount == 0) {
            result.sellError = "nothing to sell";
            return;
        }
        result.sellAmount = sellAmount;

        try IUniswapV2RouterMinimal(router).getAmountsOut(sellAmount, path) returns (uint256[] memory amounts) {
            if (amounts.length >= 2) {
                result.expectedSell = amounts[amounts.length - 1];
            } else {
                result.sellError = "unexpected sell quote length";
                return;
            }
        } catch {
            result.sellError = "V2 sell quote reverted";
            return;
        }

        uint256 balanceBefore = address(this).balance;
        // A standard swap reverts with UniswapV2: K when a token takes a
        // transfer fee: the pair receives less than the router quoted. The
        // supporting-fee variant measures the amount that actually arrived.
        try IUniswapV2RouterMinimal(router).swapExactTokensForETHSupportingFeeOnTransferTokens(
            sellAmount, 0, path, address(this), block.timestamp
        ) {
            uint256 balanceAfter = address(this).balance;
            result.received = balanceAfter >= balanceBefore ? balanceAfter - balanceBefore : 0;
            result.sellOk = true;
            return;
        } catch Error(string memory reason) {
            result.sellReverted = true;
            result.sellError = string.concat("fee-on-transfer sell reverted: ", reason);
        } catch (bytes memory data) {
            result.sellReverted = true;
            result.sellError = "fee-on-transfer sell reverted";
            result.sellRevertData = data;
        }

        // Some V2 forks do not implement the supporting-fee variant. Fall back
        // to the standard call, which is valid for tokens with no transfer fee.
        balanceBefore = address(this).balance;
        try IUniswapV2RouterMinimal(router).swapExactTokensForETH(
            sellAmount, 0, path, address(this), block.timestamp
        ) returns (uint256[] memory) {
            uint256 balanceAfter = address(this).balance;
            result.received = balanceAfter >= balanceBefore ? balanceAfter - balanceBefore : 0;
            result.sellOk = true;
            result.sellReverted = false;
            result.sellError = "";
            result.sellRevertData = "";
        } catch Error(string memory reason) {
            result.sellReverted = true;
            result.sellError = string.concat(result.sellError, "; standard sell reverted: ", reason);
        } catch (bytes memory data) {
            result.sellReverted = true;
            result.sellError = string.concat(result.sellError, "; standard sell reverted");
            if (result.sellRevertData.length == 0) result.sellRevertData = data;
        }
    }

    function _buyAerodrome(
        address router,
        address token,
        uint256 amountIn,
        IAerodromeRouterMinimal.Route[] memory routes,
        Result memory result
    ) internal {
        try IAerodromeRouterMinimal(router).getAmountsOut(amountIn, routes) returns (uint256[] memory amounts) {
            if (amounts.length >= 2) {
                result.expectedBuy = amounts[amounts.length - 1];
            } else {
                result.buyError = "unexpected quote length";
                return;
            }
        } catch {
            result.buyError = "Aerodrome quote reverted";
            return;
        }

        try IAerodromeRouterMinimal(router).swapExactETHForTokens{value: amountIn}(
            0, routes, address(this), block.timestamp
        ) returns (uint256[] memory) {
            try IERC20Minimal(token).balanceOf(address(this)) returns (uint256 balance) {
                result.bought = balance;
                result.buyOk = balance > 0;
                if (!result.buyOk) {
                    result.buyError = "buy produced zero tokens";
                }
            } catch {
                result.buyError = "balanceOf reverted after buy";
            }
        } catch Error(string memory reason) {
            result.buyError = reason;
        } catch (bytes memory data) {
            result.buyError = "Aerodrome buy reverted";
            result.buyRevertData = data;
        }
    }

    function _sellAerodrome(
        address router,
        address token,
        IAerodromeRouterMinimal.Route[] memory routes,
        Result memory result
    ) internal {
        uint256 sellAmount;
        try IERC20Minimal(token).balanceOf(address(this)) returns (uint256 balance) {
            sellAmount = balance;
        } catch {
            result.sellError = "balanceOf reverted before sell";
            return;
        }
        if (sellAmount == 0) {
            result.sellError = "nothing to sell";
            return;
        }
        result.sellAmount = sellAmount;

        try IAerodromeRouterMinimal(router).getAmountsOut(sellAmount, routes) returns (uint256[] memory amounts) {
            if (amounts.length >= 2) {
                result.expectedSell = amounts[amounts.length - 1];
            } else {
                result.sellError = "unexpected sell quote length";
                return;
            }
        } catch {
            result.sellError = "Aerodrome sell quote reverted";
            return;
        }

        uint256 balanceBefore = address(this).balance;
        try IAerodromeRouterMinimal(router).swapExactTokensForETHSupportingFeeOnTransferTokens(
            sellAmount, 0, routes, address(this), block.timestamp
        ) {
            uint256 balanceAfter = address(this).balance;
            result.received = balanceAfter >= balanceBefore ? balanceAfter - balanceBefore : 0;
            result.sellOk = true;
            return;
        } catch Error(string memory reason) {
            result.sellReverted = true;
            result.sellError = string.concat("fee-on-transfer sell reverted: ", reason);
        } catch (bytes memory data) {
            result.sellReverted = true;
            result.sellError = "fee-on-transfer sell reverted";
            result.sellRevertData = data;
        }

        balanceBefore = address(this).balance;
        try IAerodromeRouterMinimal(router).swapExactTokensForETH(
            sellAmount, 0, routes, address(this), block.timestamp
        ) returns (uint256[] memory) {
            uint256 balanceAfter = address(this).balance;
            result.received = balanceAfter >= balanceBefore ? balanceAfter - balanceBefore : 0;
            result.sellOk = true;
            result.sellReverted = false;
            result.sellError = "";
            result.sellRevertData = "";
        } catch Error(string memory reason) {
            result.sellReverted = true;
            result.sellError = string.concat(result.sellError, "; standard sell reverted: ", reason);
        } catch (bytes memory data) {
            result.sellReverted = true;
            result.sellError = string.concat(result.sellError, "; standard sell reverted");
            if (result.sellRevertData.length == 0) result.sellRevertData = data;
        }
    }

    function _buySlipstream(
        address router,
        address quoter,
        address weth,
        address token,
        int24 tickSpacing,
        uint256 amountIn,
        Result memory result
    ) internal {
        _quoteSlipstream(quoter, weth, token, amountIn, tickSpacing, true, result);
        if (!result.buyOk) {
            return;
        }

        ISlipstreamRouterMinimal.ExactInputSingleParams memory params = ISlipstreamRouterMinimal.ExactInputSingleParams({
            tokenIn: weth,
            tokenOut: token,
            tickSpacing: tickSpacing,
            recipient: address(this),
            amountIn: amountIn,
            amountOutMinimum: 0,
            sqrtPriceLimitX96: 0
        });

        try ISlipstreamRouterMinimal(router).exactInputSingle{value: amountIn}(params) returns (uint256) {
            try IERC20Minimal(token).balanceOf(address(this)) returns (uint256 balance) {
                result.bought = balance;
                result.buyOk = balance > 0;
                if (!result.buyOk) {
                    result.buyError = "buy produced zero tokens";
                }
            } catch {
                result.buyOk = false;
                result.buyError = "balanceOf reverted after Slipstream buy";
            }
        } catch Error(string memory reason) {
            result.buyOk = false;
            result.buyError = reason;
        } catch (bytes memory data) {
            result.buyOk = false;
            result.buyError = "Slipstream buy reverted";
            result.buyRevertData = data;
        }
    }

    function _sellSlipstream(
        address router,
        address quoter,
        address weth,
        address token,
        int24 tickSpacing,
        Result memory result
    ) internal {
        uint256 sellAmount;
        try IERC20Minimal(token).balanceOf(address(this)) returns (uint256 balance) {
            sellAmount = balance;
        } catch {
            result.sellError = "balanceOf reverted before Slipstream sell";
            return;
        }
        if (sellAmount == 0) {
            result.sellError = "nothing to sell";
            return;
        }
        result.sellAmount = sellAmount;

        _quoteSlipstream(quoter, token, weth, sellAmount, tickSpacing, false, result);
        if (bytes(result.sellError).length != 0) {
            return;
        }

        ISlipstreamRouterMinimal.ExactInputSingleParams memory params = ISlipstreamRouterMinimal.ExactInputSingleParams({
            tokenIn: token,
            tokenOut: weth,
            tickSpacing: tickSpacing,
            recipient: address(this),
            amountIn: sellAmount,
            amountOutMinimum: 0,
            sqrtPriceLimitX96: 0
        });

        uint256 balanceBefore = address(this).balance;
        try ISlipstreamRouterMinimal(router).exactInputSingle(params) returns (uint256) {
            uint256 wethBalance;
            try IERC20Minimal(weth).balanceOf(address(this)) returns (uint256 balance) {
                wethBalance = balance;
            } catch {
                result.sellError = "WETH balanceOf failed";
                return;
            }
            if (wethBalance > 0) {
                try IWETHMinimal(weth).withdraw(wethBalance) {} catch {
                    result.sellError = "WETH unwrap failed";
                    return;
                }
            }
            uint256 balanceAfter = address(this).balance;
            result.received = balanceAfter >= balanceBefore ? balanceAfter - balanceBefore : 0;
            result.sellOk = true;
        } catch Error(string memory reason) {
            result.sellReverted = true;
            result.sellError = reason;
        } catch (bytes memory data) {
            result.sellReverted = true;
            result.sellError = "Slipstream sell reverted";
            result.sellRevertData = data;
        }
    }

    function _quoteSlipstream(
        address quoter,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        int24 tickSpacing,
        bool isBuy,
        Result memory result
    ) internal {
        try ISlipstreamQuoterV2Minimal(quoter).quoteExactInputSingle(
            ISlipstreamQuoterV2Minimal.QuoteExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                amountIn: amountIn,
                tickSpacing: tickSpacing,
                sqrtPriceLimitX96: 0
            })
        ) returns (uint256 amountOut, uint160, uint32, uint256) {
            if (isBuy) {
                result.expectedBuy = amountOut;
                result.buyOk = amountOut > 0;
                if (!result.buyOk) {
                    result.buyError = "Slipstream quote returned zero";
                }
            } else {
                result.expectedSell = amountOut;
            }
        } catch {
            if (isBuy) {
                result.buyError = "Slipstream buy quote reverted";
            } else {
                result.sellError = "Slipstream sell quote reverted";
            }
        }
    }

    function _transferProbe(
        address token,
        address recipient,
        uint256 requested,
        Result memory result
    ) internal {
        if (recipient == address(0) || requested == 0) {
            return;
        }
        uint256 amount = requested > result.bought ? result.bought : requested;
        result.transferRequested = amount;

        uint256 recipientBefore;
        try IERC20Minimal(token).balanceOf(recipient) returns (uint256 balance) {
            recipientBefore = balance;
        } catch {
            result.transferError = "recipient balanceOf reverted";
            return;
        }

        try IERC20Minimal(token).transfer(recipient, amount) returns (bool ok) {
            if (!ok) {
                result.transferError = "transfer returned false";
                return;
            }
            try IERC20Minimal(token).balanceOf(recipient) returns (uint256 recipientAfter) {
                result.transferReceived = recipientAfter >= recipientBefore ? recipientAfter - recipientBefore : 0;
                result.transferOk = true;
            } catch {
                result.transferError = "recipient balanceOf reverted after transfer";
            }
        } catch Error(string memory reason) {
            result.transferError = reason;
        } catch (bytes memory data) {
            result.transferError = "transfer reverted";
            result.transferRevertData = data;
        }
    }

    function _approveToken(address token, address spender, uint256 amount)
        internal
        returns (bool ok, string memory error, bytes memory revertData)
    {
        (bool okCall, bytes memory data) =
            token.call(abi.encodeWithSelector(0x095ea7b3, spender, amount));
        if (okCall && _allowanceAtLeast(token, spender, amount)) {
            return (true, "", data);
        }

        // Tokens such as USDT require resetting the allowance to zero first.
        (bool zeroOk, bytes memory zeroData) =
            token.call(abi.encodeWithSelector(0x095ea7b3, spender, uint256(0)));
        if (!zeroOk) {
            return (false, _decodeReason(zeroData, "approve(0) reverted"), zeroData);
        }
        (bool retryOk, bytes memory retryData) =
            token.call(abi.encodeWithSelector(0x095ea7b3, spender, amount));
        if (!retryOk) {
            return (false, _decodeReason(retryData, "approve reverted"), retryData);
        }
        if (_allowanceAtLeast(token, spender, amount)) {
            return (true, "", retryData);
        }
        return (false, "allowance lower than requested after approve", retryData);
    }

    function _allowanceAtLeast(address token, address spender, uint256 amount) internal view returns (bool) {
        try IERC20Minimal(token).allowance(address(this), spender) returns (uint256 allowed) {
            return allowed >= amount;
        } catch {
            return true;
        }
    }

    function _buyV3(
        address router,
        address quoter,
        address weth,
        address token,
        uint24 fee,
        uint256 amountIn,
        Result memory result
    ) internal {
        _quoteV3(quoter, weth, token, amountIn, fee, true, result);
        if (!result.buyOk) {
            return;
        }

        ISwapRouter02Minimal.ExactInputSingleParams memory params = ISwapRouter02Minimal.ExactInputSingleParams({
            tokenIn: weth,
            tokenOut: token,
            fee: fee,
            recipient: address(this),
            amountIn: amountIn,
            amountOutMinimum: 0,
            sqrtPriceLimitX96: 0
        });

        try ISwapRouter02Minimal(router).exactInputSingle{value: amountIn}(params) returns (uint256) {
            try IERC20Minimal(token).balanceOf(address(this)) returns (uint256 balance) {
                result.bought = balance;
                result.buyOk = balance > 0;
                if (!result.buyOk) {
                    result.buyError = "buy produced zero tokens";
                }
            } catch {
                result.buyOk = false;
                result.buyError = "balanceOf reverted after V3 buy";
            }
        } catch Error(string memory reason) {
            result.buyOk = false;
            result.buyError = reason;
        } catch (bytes memory data) {
            result.buyOk = false;
            result.buyError = "V3 buy reverted";
            result.buyRevertData = data;
        }
    }

    function _sellV3(
        address router,
        address quoter,
        address weth,
        address token,
        uint24 fee,
        Result memory result
    ) internal {
        uint256 sellAmount;
        try IERC20Minimal(token).balanceOf(address(this)) returns (uint256 balance) {
            sellAmount = balance;
        } catch {
            result.sellError = "balanceOf reverted before V3 sell";
            return;
        }
        if (sellAmount == 0) {
            result.sellError = "nothing to sell";
            return;
        }
        result.sellAmount = sellAmount;

        _quoteV3(quoter, token, weth, sellAmount, fee, false, result);
        if (bytes(result.sellError).length != 0) {
            return;
        }

        ISwapRouter02Minimal.ExactInputSingleParams memory params = ISwapRouter02Minimal.ExactInputSingleParams({
            tokenIn: token,
            tokenOut: weth,
            fee: fee,
            recipient: address(this),
            amountIn: sellAmount,
            amountOutMinimum: 0,
            sqrtPriceLimitX96: 0
        });

        uint256 balanceBefore = address(this).balance;
        try ISwapRouter02Minimal(router).exactInputSingle(params) returns (uint256) {
            uint256 wethBalance;
            try IERC20Minimal(weth).balanceOf(address(this)) returns (uint256 balance) {
                wethBalance = balance;
            } catch {
                result.sellError = "WETH balanceOf failed";
                return;
            }
            if (wethBalance > 0) {
                try IWETHMinimal(weth).withdraw(wethBalance) {} catch {
                    result.sellError = "WETH unwrap failed";
                    return;
                }
            }
            uint256 balanceAfter = address(this).balance;
            result.received = balanceAfter >= balanceBefore ? balanceAfter - balanceBefore : 0;
            result.sellOk = true;
        } catch Error(string memory reason) {
            result.sellReverted = true;
            result.sellError = reason;
        } catch (bytes memory data) {
            result.sellReverted = true;
            result.sellError = "V3 sell reverted";
            result.sellRevertData = data;
        }
    }

    function _quoteV3(
        address quoter,
        address tokenIn,
        address tokenOut,
        uint256 amountIn,
        uint24 fee,
        bool isBuy,
        Result memory result
    ) internal {
        try IQuoterV2Minimal(quoter).quoteExactInputSingle(
            IQuoterV2Minimal.QuoteExactInputSingleParams({
                tokenIn: tokenIn,
                tokenOut: tokenOut,
                amountIn: amountIn,
                fee: fee,
                sqrtPriceLimitX96: 0
            })
        ) returns (uint256 amountOut, uint160, uint32, uint256) {
            if (isBuy) {
                result.expectedBuy = amountOut;
                result.buyOk = amountOut > 0;
                if (!result.buyOk) {
                    result.buyError = "V3 quote returned zero";
                }
            } else {
                result.expectedSell = amountOut;
            }
        } catch {
            if (isBuy) {
                result.buyError = "V3 buy quote reverted";
            } else {
                result.sellError = "V3 sell quote reverted";
            }
        }
    }

    function _decodeReason(bytes memory data, string memory fallbackReason)
        internal
        pure
        returns (string memory)
    {
        if (data.length >= 68 && bytes4(data) == 0x08c379a0) {
            assembly {
                data := add(data, 0x04)
            }
            return abi.decode(data, (string));
        }
        return fallbackReason;
    }
}
