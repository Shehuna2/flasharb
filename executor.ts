import {
  PublicClient,
  WalletClient,
  Address,
  parseAbi,
  encodeFunctionData,
  parseGwei,
} from "viem";
import { ArbOpportunity } from "./arbEngine";
import { TOKENS, ROUTERS, BOT_CONFIG } from "./config";
import { logger } from "./logger";

// ─── FlashArb Contract ABI (only what bot needs) ─────────────────────────────
const FLASH_ARB_ABI = parseAbi([
  `function executeArb(
    tuple(
      uint8 dexType,
      address router,
      address tokenIn,
      address tokenOut,
      uint24 fee,
      bool stable,
      address factory,
      uint256 amountOutMin
    )[] legs,
    uint256 loanAmount,
    uint256 minProfit
  ) external`,
  "function withdraw(address token, uint256 amount) external",
  "function withdrawAll(address token) external",
  "event ArbExecuted(address indexed startToken, uint256 loanAmount, uint256 profit, uint256 timestamp)",
]);

// DexType enum values (must match Solidity)
const DEX_TYPE = { uniswapV3: 0, aerodrome: 1 } as const;

// ─── Executor ─────────────────────────────────────────────────────────────────
export class Executor {
  private publicClient: PublicClient;
  private walletClient: WalletClient;
  private contractAddress: Address;
  private executedCount = 0;
  private failedCount = 0;

  constructor(
    publicClient: PublicClient,
    walletClient: WalletClient,
    contractAddress: Address
  ) {
    this.publicClient = publicClient;
    this.walletClient = walletClient;
    this.contractAddress = contractAddress;
  }

  /**
   * Simulate + Execute an arbitrage opportunity.
   * Steps:
   *  1. Check gas price is acceptable
   *  2. Simulate via eth_call to catch reverts
   *  3. Submit transaction
   *  4. Wait for receipt
   */
  async execute(opp: ArbOpportunity, amountsOutMin: bigint[]): Promise<boolean> {
    // ── Gas price guard ───────────────────────────────────────────────────────
    const gasPrice = await this.publicClient.getGasPrice();
    const maxGasWei = parseGwei(String(BOT_CONFIG.MAX_GAS_PRICE_GWEI));
    if (gasPrice > maxGasWei) {
      logger.warn(`Gas price too high: ${gasPrice} > ${maxGasWei}. Skipping.`);
      return false;
    }

    // ── Build calldata ────────────────────────────────────────────────────────
    const legs = opp.route.legs.map((leg, i) => ({
      dexType: DEX_TYPE[leg.dex],
      router: leg.dex === "uniswapV3"
        ? ROUTERS.UNISWAP_V3 as Address
        : ROUTERS.AERODROME as Address,
      tokenIn: TOKENS[leg.tokenIn] as Address,
      tokenOut: TOKENS[leg.tokenOut] as Address,
      fee: leg.fee,
      stable: leg.stable ?? false,
      factory: leg.dex === "aerodrome"
        ? ROUTERS.AERODROME_FACTORY as Address
        : "0x0000000000000000000000000000000000000000" as Address,
      amountOutMin: amountsOutMin[i] ?? 0n,
    }));

    const minProfit = opp.netProfit / 2n; // Accept 50% of expected profit as minimum

    // ── Simulate first ────────────────────────────────────────────────────────
    logger.info(`🔬 Simulating arb: ${opp.route.name}`);
    try {
      await this.publicClient.simulateContract({
        address: this.contractAddress,
        abi: FLASH_ARB_ABI,
        functionName: "executeArb",
        args: [legs, opp.loanAmount, minProfit],
        account: this.walletClient.account!,
      });
    } catch (err) {
      logger.warn(`Simulation failed for ${opp.route.name}`, { error: String(err) });
      this.failedCount++;
      return false;
    }

    // ── Submit transaction ────────────────────────────────────────────────────
    logger.info(`🚀 Submitting arb tx: ${opp.route.name}`, {
      loanAmount: opp.loanAmount.toString(),
      expectedProfit: opp.netProfit.toString(),
    });

    try {
      const hash = await this.walletClient.writeContract({
        address: this.contractAddress,
        abi: FLASH_ARB_ABI,
        functionName: "executeArb",
        args: [legs, opp.loanAmount, minProfit],
        gas: BOT_CONFIG.ARB_GAS_LIMIT,
        gasPrice,
      });

      logger.info(`📤 Tx submitted: ${hash}`);

      // ── Wait for confirmation ───────────────────────────────────────────────
      const receipt = await this.publicClient.waitForTransactionReceipt({ hash });

      if (receipt.status === "success") {
        this.executedCount++;
        logger.info(`✅ Arb confirmed! Block: ${receipt.blockNumber}`, {
          txHash: hash,
          gasUsed: receipt.gasUsed.toString(),
          route: opp.route.name,
        });
        return true;
      } else {
        this.failedCount++;
        logger.error(`❌ Arb reverted on-chain`, { txHash: hash });
        return false;
      }
    } catch (err) {
      this.failedCount++;
      logger.error(`Failed to submit tx`, { error: String(err) });
      return false;
    }
  }

  getStats() {
    return { executed: this.executedCount, failed: this.failedCount };
  }
}
