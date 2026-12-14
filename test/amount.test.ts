import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { bcs } from "@mysten/sui/bcs";
import type { SuiGrpcClient } from "@mysten/sui/grpc";
import { Transaction, type Argument } from "@mysten/sui/transactions";
import { fromBase64 } from "@mysten/sui/utils";
import { SuiUSDE } from "../src/suiusde.js";
import { parseAmount } from "../src/utils/amount.js";
import { getCoin } from "../src/utils/coin.js";
import { MAINNET_CONSTANTS } from "../src/utils/constants.js";
import { getClient } from "../src/utils/transaction.js";

const ADDRESS =
  "0x146e9f538b1f99bb9dad3d4b4d4401a570c94bc7618903c63501007100b08438";
const U64_MAX = "18446744073709551615";
const U64_MAX_DECIMAL = "18446744073709.551615";

/// Decode the u64 a transaction argument points at.
const u64Input = (tx: Transaction, argument: Argument | undefined) => {
  assert.ok(argument?.$kind === "Input");
  const input = tx.getData().inputs[argument.Input];
  assert.ok(input?.$kind === "Pure");
  return bcs.u64().parse(fromBase64(input.Pure.bytes));
};

test("regression: six-decimal amounts are not truncated", () => {
  // The previous float conversion lost one base unit here.
  assert.equal(Math.floor(parseFloat("1.000001") * 10 ** 6), 1000000);
  assert.equal(parseAmount("1.000001", "amount"), 1000001n);

  assert.equal(parseAmount("8.2", "amount"), 8200000n);
  assert.equal(parseAmount("16.4", "amount"), 16400000n);
  assert.equal(parseAmount("1.005", "amount"), 1005000n);
});

test("parses plain decimals into base units", () => {
  assert.equal(parseAmount("100", "amount"), 100000000n);
  assert.equal(parseAmount("99.5", "amount"), 99500000n);
  assert.equal(parseAmount("0.000001", "amount"), 1n);
  assert.equal(parseAmount("007.50", "amount"), 7500000n);
  assert.equal(parseAmount(".5", "amount"), 500000n);
  assert.equal(parseAmount("5.", "amount"), 5000000n);
});

test("zero is rejected unless explicitly allowed", () => {
  for (const zero of ["0", "0.0", "0.000000", ".0", "000"]) {
    assert.throws(() => parseAmount(zero, "amount"), /greater than zero/, zero);
    assert.equal(parseAmount(zero, "minAmountOut", { allowZero: true }), 0n);
  }
});

test("rejects malformed strings", () => {
  for (const bad of [
    "",
    " ",
    ".",
    "abc",
    "1abc",
    "1e3",
    "1e-6",
    "-1",
    "+1",
    "-0",
    "1,5",
    "1,000.5",
    "1_000",
    "1.2.3",
    " 1",
    "1 ",
    "1\n",
    "0x10",
    "NaN",
    "Infinity",
    "１",
  ]) {
    for (const allowZero of [false, true]) {
      assert.throws(
        () => parseAmount(bad, "amount", { allowZero }),
        /^Error: Invalid amount\. Must be a plain decimal number\.$/,
        JSON.stringify(bad),
      );
    }
  }
});

test("rejects excessive precision instead of rounding", () => {
  for (const bad of ["1.0000001", "0.0000001", "0.0000009", "1.00000010"]) {
    for (const allowZero of [false, true]) {
      assert.throws(
        () => parseAmount(bad, "amount", { allowZero }),
        /at most 6 decimal places/,
        bad,
      );
    }
  }
  // Trailing zeros lose nothing, so they are still exact.
  assert.equal(parseAmount("1.0000010", "amount"), 1000001n);
  assert.equal(parseAmount("1.000000000", "amount"), 1000000n);
});

test("enforces the u64 boundary", () => {
  assert.equal(parseAmount(U64_MAX_DECIMAL, "amount"), BigInt(U64_MAX));
  for (const bad of [
    "18446744073709.551616",
    "18446744073709.6",
    "18446744073710",
    "99999999999999999999999999999999999999",
  ]) {
    assert.throws(() => parseAmount(bad, "amount"), /maximum u64/, bad);
  }
});

test("the input amount is split off exactly", async () => {
  const client = {
    core: {
      listCoins: async () => ({
        objects: [{ objectId: ADDRESS, balance: U64_MAX }],
      }),
    },
  } as unknown as SuiGrpcClient;

  for (const [amount, expected] of [
    ["1.000001", "1000001"],
    [U64_MAX_DECIMAL, U64_MAX],
  ] as const) {
    const tx = new Transaction();
    await getCoin(
      tx,
      client,
      ADDRESS,
      parseAmount(amount, "amount"),
      MAINNET_CONSTANTS.collaterals.usdc.type,
    );
    const split = tx.getData().commands.find((c) => c.$kind === "SplitCoins");
    assert.equal(u64Input(tx, split?.SplitCoins?.amounts[0]), expected);
  }
});

test("mint and redeem orders carry the exact minimum output", () => {
  // The client is only stored here; nothing below makes a request.
  const sdk = new SuiUSDE(MAINNET_CONSTANTS, getClient("localnet"));

  for (const action of ["mint", "redeem"] as const) {
    for (const [minAmountOut, expected] of [
      [1000001, "1000001"], // existing callers pass a number
      [parseAmount("1.000001", "minAmountOut"), "1000001"],
      [parseAmount("0", "minAmountOut", { allowZero: true }), "0"],
      [parseAmount(U64_MAX_DECIMAL, "minAmountOut"), U64_MAX],
    ] as const) {
      const tx = new Transaction();
      sdk.benefactorActions(tx)[action]({
        coin: ADDRESS,
        expiryMs: 1,
        minAmountOut,
        nonce: "n1",
        collateralKey: "usdc",
        oracleProof: sdk.newOracleProof(tx, "usdc"),
      });
      const order = tx
        .getData()
        .commands.find((c) => c.MoveCall?.module === "order");
      assert.equal(u64Input(tx, order?.MoveCall?.arguments[2]), expected);
    }
  }
});

test("CLI entry points reject bad amounts before any RPC", () => {
  const cwd = fileURLToPath(new URL("..", import.meta.url));

  for (const script of ["src/mint.ts", "src/redeem.ts"]) {
    for (const [amount, minAmountOut, error] of [
      ["0", "0", "Invalid amount. Must be greater than zero."],
      ["1.0000001", "0", "Invalid amount. Must have at most 6 decimal places."],
      ["1,5", "0", "Invalid amount. Must be a plain decimal number."],
      [
        "18446744073709.551616",
        "0",
        "Invalid amount. Exceeds the maximum u64 value.",
      ],
      ["1", "-1", "Invalid minAmountOut. Must be a plain decimal number."],
      [
        "1",
        "0.0000001",
        "Invalid minAmountOut. Must have at most 6 decimal places.",
      ],
      [
        "1",
        "18446744073710",
        "Invalid minAmountOut. Exceeds the maximum u64 value.",
      ],
    ] as const) {
      const result = spawnSync(
        process.execPath,
        ["--import", "tsx", script, ADDRESS, amount, "5", minAmountOut, "n1"],
        {
          cwd,
          encoding: "utf8",
          timeout: 30_000,
          // Never a real endpoint: a regression here must not reach mainnet.
          env: { ...process.env, SUI_GRPC_URL: "http://127.0.0.1:1" },
        },
      );
      const label = `${script} ${amount} ${minAmountOut}`;
      assert.equal(result.status, 1, label);
      assert.equal(result.stderr, `${error}\n`, label);
      // The CLI logs the order before its first request, so no output means
      // it exited before creating a client.
      assert.equal(result.stdout, "", label);
    }
  }
});
