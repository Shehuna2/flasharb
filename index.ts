import "dotenv/config";
import { createPublicClient, createWalletClient, http, Address } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { PriceMonitor } from "./priceMonitor";
import { ArbEngine } from "./arbEngine";
import { Executor } from "./executor";
import { BOT_CONFIG } from "./config";
import { logger } from "./logger";
import * as fs from "fs";

// ─── Env validation ───────────────────────────────────────────────────────────
const required = ["PRIVATE_KEY", "BASE_RPC_URL", "FLASH_ARB_CONTRACT"];
for (const key of required) {
  if (!process.env[key]) {
    logger.error(`Missing required env var: ${key}`);
    process.exit(1);
  }
}

const PRIVATE_KEY = process.env.PRIVATE_KEY as `0x${string}`;
const BASE_RPC_URL = process.env.BASE_RPC_URL as string;
const CONTRACT_ADDRESS = process.env.FLASH_ARB_CONTRACT as Address;

// ─── Bootstrap ────────────────────────────────────────────────────────────────
async function main() {
  // Ensure logs directory exists
  if (!fs.existsSync("logs")) fs.mkdirSync("logs");

  logger.info("🤖 FlashArb Bot Starting...", {
    contract: CONTRACT_ADDRESS,
    rpc: BASE_RPC_URL.substring(0, 40) + "...",
  });

  // Viem clients
  const publicClient = createPublicClient({
    chain: base,
    transport: http(BASE_RPC_URL),
  });

  const account = privateKeyToAccount(PRIVATE_KEY);
  const walletClient = createWalletClient({
    account,
    chain: base,
    transport: http(BASE_RPC_URL),
  });

  logger.info(`👛 Wallet: ${account.address}`);

  // Check wallet ETH balance for gas
  const balance = await publicClient.getBalance({ address: account.address });
  logger.info(`💰 ETH balance: ${Number(balance) / 1e18} ETH`);
  if (balance < BigInt(1e16)) { // < 0.01 ETH
    logger.warn("⚠️  Low ETH balance — may not have enough for gas");
  }

  // Initialize components
  const monitor = new PriceMonitor(publicClient);
  const engine = new ArbEngine(publicClient, monitor);
  const executor = new Executor(publicClient, walletClient, CONTRACT_ADDRESS);

  logger.info(`📡 Monitoring ${BOT_CONFIG.POLL_INTERVAL_MS}ms polling interval`);
  logger.info("🔍 Watching routes:");

  // Main loop
  let blockNumber = 0n;
  let isExecuting = false;

  // Subscribe to new blocks
  const unwatch = publicClient.watchBlockNumber({
    onBlockNumber: async (newBlock) => {
      if (isExecuting) return; // Don't overlap executions

      blockNumber = newBlock;
      logger.debug(`📦 Block ${newBlock}`);

      try {
        isExecuting = true;
        const opportunities = await engine.findOpportunities();

        if (opportunities.length === 0) {
          logger.debug("No profitable opportunities this block");
          return;
        }

        // Take the best opportunity
        const best = opportunities[0];
        logger.info(`💡 Best opportunity: ${best.route.name}`, {
          netProfit: best.netProfit.toString(),
          block: newBlock.toString(),
        });

        const amountsOutMin = engine.calculateAmountsOutMin(best.legAmounts);
        await executor.execute(best, amountsOutMin);

        const stats = executor.getStats();
        logger.info(`📊 Stats: ${stats.executed} executed, ${stats.failed} failed`);

      } catch (err) {
        logger.error("Error in main loop", { error: String(err) });
      } finally {
        isExecuting = false;
      }
    },
    onError: (err) => {
      logger.error("Block watch error", { error: String(err) });
    },
    poll: true,
    pollingInterval: BOT_CONFIG.POLL_INTERVAL_MS,
    emitOnBegin: true,
  });

  logger.info("✅ Bot is running. Press Ctrl+C to stop.");

  // ── Graceful shutdown ───────────────────────────────────────────────────────
  const shutdown = async (signal: string) => {
    logger.info(`\n🛑 Received ${signal}. Shutting down...`);
    unwatch();
    const stats = executor.getStats();
    logger.info("Final stats:", stats);
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("uncaughtException", (err) => {
    logger.error("Uncaught exception", { error: String(err) });
    shutdown("uncaughtException");
  });
}

main().catch((err) => {
  logger.error("Fatal startup error", { error: String(err) });
  process.exit(1);
});
