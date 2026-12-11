// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

interface IERC20Dex {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

/// @title Minimal WETH for the offline test market.
contract MockWETH is IERC20Dex {
    string public constant name = "Wrapped Ether";
    string public constant symbol = "WETH";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Deposit(address indexed account, uint256 amount);
    event Withdrawal(address indexed account, uint256 amount);

    receive() external payable {
        deposit();
    }

    function deposit() public payable {
        totalSupply += msg.value;
        balanceOf[msg.sender] += msg.value;
        emit Deposit(msg.sender, msg.value);
        emit Transfer(address(0), msg.sender, msg.value);
    }

    function withdraw(uint256 amount) external {
        require(balanceOf[msg.sender] >= amount, "WETH: balance");
        balanceOf[msg.sender] -= amount;
        totalSupply -= amount;
        emit Transfer(msg.sender, address(0), amount);
        emit Withdrawal(msg.sender, amount);
        (bool ok,) = msg.sender.call{value: amount}("");
        require(ok, "WETH: send");
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        emit Approval(msg.sender, spender, amount);
        return true;
    }

    function transfer(address to, uint256 amount) external returns (bool) {
        _move(msg.sender, to, amount);
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external returns (bool) {
        uint256 allowed = allowance[from][msg.sender];
        if (allowed != type(uint256).max) {
            require(allowed >= amount, "WETH: allowance");
            allowance[from][msg.sender] = allowed - amount;
        }
        _move(from, to, amount);
        return true;
    }

    function _move(address from, address to, uint256 amount) internal {
        require(balanceOf[from] >= amount, "WETH: balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;
        emit Transfer(from, to, amount);
    }
}

/// @title Constant-product pair. Reserves are derived from token balances, like a
/// real Uniswap V2 pair, so the router and the token both see realistic balances.
contract MockPair {
    address public immutable token0;
    address public immutable token1;
    uint112 private reserve0;
    uint112 private reserve1;
    uint32 private blockTimestampLast;
    uint256 public constant FEE_NUMERATOR = 997;
    uint256 public constant FEE_DENOMINATOR = 1000;

    event Swap(address indexed sender, address indexed to, address tokenIn, uint256 amountIn, uint256 amountOut);
    event Sync(uint112 reserve0, uint112 reserve1);

    constructor(address tokenA, address tokenB) {
        require(tokenA != tokenB, "PAIR: identical");
        require(tokenA != address(0) && tokenB != address(0), "PAIR: zero");
        (token0, token1) = tokenA < tokenB ? (tokenA, tokenB) : (tokenB, tokenA);
    }

    /// @notice Records current balances as the new reserves, like Uniswap V2 sync().
    function sync() public {
        reserve0 = uint112(IERC20Dex(token0).balanceOf(address(this)));
        reserve1 = uint112(IERC20Dex(token1).balanceOf(address(this)));
        blockTimestampLast = uint32(block.timestamp);
        emit Sync(reserve0, reserve1);
    }

    function getReserves() external view returns (uint112, uint112, uint32) {
        return (reserve0, reserve1, blockTimestampLast);
    }

    /// @notice Swaps tokens that were already transferred into the pair. The real
    /// input is measured from the balance delta, so a transfer tax reduces the
    /// effective input exactly as it does on a live pair.
    function swap(address tokenIn, uint256, address to) external returns (uint256 amountOut) {
        require(tokenIn == token0 || tokenIn == token1, "PAIR: token");
        bool inIs0 = tokenIn == token0;
        uint256 balanceIn = IERC20Dex(tokenIn).balanceOf(address(this));
        uint256 balanceOut = IERC20Dex(inIs0 ? token1 : token0).balanceOf(address(this));
        uint256 amountIn = inIs0 ? balanceIn - reserve0 : balanceIn - reserve1;
        require(amountIn > 0, "PAIR: no input");

        amountOut = _getAmountOut(
            amountIn,
            inIs0 ? reserve0 : reserve1,
            inIs0 ? reserve1 : reserve0
        );
        IERC20Dex(inIs0 ? token1 : token0).transfer(to, amountOut);

        if (inIs0) {
            reserve0 = uint112(balanceIn);
            reserve1 = uint112(balanceOut - amountOut);
        } else {
            reserve0 = uint112(balanceOut - amountOut);
            reserve1 = uint112(balanceIn);
        }
        blockTimestampLast = uint32(block.timestamp);
        emit Swap(msg.sender, to, tokenIn, amountIn, amountOut);
        emit Sync(reserve0, reserve1);
    }

    function _getAmountOut(uint256 amountIn, uint256 reserveIn, uint256 reserveOut)
        internal
        pure
        returns (uint256 amountOut)
    {
        require(reserveIn > 0 && reserveOut > 0, "PAIR: liquidity");
        uint256 amountInWithFee = amountIn * FEE_NUMERATOR;
        amountOut = (amountInWithFee * reserveOut) / (reserveIn * FEE_DENOMINATOR + amountInWithFee);
        require(amountOut > 0 && amountOut < reserveOut, "PAIR: output");
    }
}

/// @title Uniswap V2 compatible router used by the offline test market.
contract MockRouter {
    MockWETH public immutable weth;
    mapping(address => mapping(address => address)) internal pairs;

    constructor(MockWETH weth_) {
        weth = weth_;
    }

    receive() external payable {}

    function setPair(address tokenA, address tokenB, address pair) external {
        pairs[tokenA][tokenB] = pair;
        pairs[tokenB][tokenA] = pair;
    }

    function pairFor(address tokenA, address tokenB) public view returns (address) {
        return pairs[tokenA][tokenB];
    }

    function getAmountsOut(uint256 amountIn, address[] calldata path)
        external
        view
        returns (uint256[] memory amounts)
    {
        require(path.length >= 2, "ROUTER: path");
        amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        for (uint256 index = 0; index < path.length - 1; index += 1) {
            (uint256 reserveIn, uint256 reserveOut) = _reserves(path[index], path[index + 1]);
            require(reserveIn > 0 && reserveOut > 0, "ROUTER: liquidity");
            uint256 amountInWithFee = amounts[index] * 997;
            amounts[index + 1] = (amountInWithFee * reserveOut) / (reserveIn * 1000 + amountInWithFee);
        }
    }

    function swapExactETHForTokens(uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        payable
        returns (uint256[] memory amounts)
    {
        require(block.timestamp <= deadline, "ROUTER: deadline");
        require(path.length >= 2 && path[0] == address(weth), "ROUTER: path");
        weth.deposit{value: msg.value}();
        amounts = new uint256[](path.length);
        amounts[0] = msg.value;
        uint256 current = msg.value;
        for (uint256 index = 0; index < path.length - 1; index += 1) {
            address pair = _requirePair(path[index], path[index + 1]);
            IERC20Dex(path[index]).transfer(pair, current);
            current = MockPair(pair).swap(path[index], current, index == path.length - 2 ? to : address(this));
            amounts[index + 1] = current;
        }
        require(amounts[amounts.length - 1] >= amountOutMin, "ROUTER: slippage");
    }

    function swapExactTokensForETH(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        returns (uint256[] memory amounts)
    {
        return _swapExactTokensForETH(amountIn, amountOutMin, path, to, deadline, true);
    }

    /// @notice Fee-on-transfer variant. It measures the amount that actually
    /// arrived at the pair instead of the nominal amount.
    function swapExactTokensForETHSupportingFeeOnTransferTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts) {
        return _swapExactTokensForETH(amountIn, amountOutMin, path, to, deadline, false);
    }

    function _swapExactTokensForETH(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline,
        bool enforceExactInput
    ) internal returns (uint256[] memory amounts) {
        require(block.timestamp <= deadline, "ROUTER: deadline");
        require(path.length >= 2 && path[path.length - 1] == address(weth), "ROUTER: path");
        amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        uint256 current = amountIn;
        for (uint256 index = 0; index < path.length - 1; index += 1) {
            address pair = _requirePair(path[index], path[index + 1]);
            uint256 received;
            if (index == 0) {
                uint256 beforeBalance = IERC20Dex(path[index]).balanceOf(pair);
                require(IERC20Dex(path[index]).transferFrom(msg.sender, pair, current), "ROUTER: transferFrom");
                received = IERC20Dex(path[index]).balanceOf(pair) - beforeBalance;
            } else {
                uint256 beforeBalance = IERC20Dex(path[index]).balanceOf(pair);
                require(IERC20Dex(path[index]).transfer(pair, current), "ROUTER: transfer");
                received = IERC20Dex(path[index]).balanceOf(pair) - beforeBalance;
            }
            // Real Uniswap V2 reverts with K when a fee reduces the amount that
            // reaches the pair. This check makes the mock catch that bug.
            if (enforceExactInput) require(received == current, "UniswapV2: K");
            current = MockPair(pair).swap(path[index], received, address(this));
            amounts[index + 1] = current;
        }
        uint256 wethOut = weth.balanceOf(address(this));
        if (wethOut > 0) weth.withdraw(wethOut);
        uint256 ethOut = address(this).balance;
        require(ethOut >= amountOutMin, "ROUTER: slippage");
        (bool ok,) = to.call{value: ethOut}("");
        require(ok, "ROUTER: send");
    }

    function swapExactTokensForTokens(uint256 amountIn, uint256 amountOutMin, address[] calldata path, address to, uint256 deadline)
        external
        returns (uint256[] memory amounts)
    {
        require(block.timestamp <= deadline, "ROUTER: deadline");
        require(path.length >= 2, "ROUTER: path");
        IERC20Dex(path[0]).transferFrom(msg.sender, _requirePair(path[0], path[1]), amountIn);
        amounts = new uint256[](path.length);
        amounts[0] = amountIn;
        uint256 current = amountIn;
        for (uint256 index = 0; index < path.length - 1; index += 1) {
            address pair = _requirePair(path[index], path[index + 1]);
            current = MockPair(pair).swap(path[index], current, index == path.length - 2 ? to : address(this));
            amounts[index + 1] = current;
        }
        require(amounts[amounts.length - 1] >= amountOutMin, "ROUTER: slippage");
    }

    function _requirePair(address tokenA, address tokenB) internal view returns (address pair) {
        pair = pairs[tokenA][tokenB];
        require(pair != address(0), "ROUTER: no pair");
    }

    function _reserves(address tokenIn, address tokenOut) internal view returns (uint256 reserveIn, uint256 reserveOut) {
        address pair = _requirePair(tokenIn, tokenOut);
        address token0 = MockPair(pair).token0();
        (uint112 reserve0, uint112 reserve1,) = MockPair(pair).getReserves();
        (reserveIn, reserveOut) = tokenIn == token0 ? (reserve0, reserve1) : (reserve1, reserve0);
    }
}
