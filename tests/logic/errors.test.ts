import { describe, it, expect, vi } from "vitest";
import { BaseError, ContractFunctionRevertedError, encodeErrorResult, toHex } from "viem";
import {
    KokioError,
    NullOrUndefinedValueError,
    MissingSmartWalletError,
    MissingEOAWalletError,
    InvalidClientError,
    UnsupportedChainError,
    UnconfiguredChainError,
    CounterfactualMismatchError,
    ContractRevertError,
    decodeContractRevert,
    toContractRevertError,
    writeContractOrThrow,
} from "../../src/logic/errors.js";
import { DeviceWalletFactory, PaymentAdapter, ProtocolAdmin } from "../../src/abis/index.js";
import { BASE_BUILDER_CODE_SUFFIX } from "../../src/logic/constants.js";
import { makeMockWalletClient } from "../utils/mockClient.js";

describe("typed errors", () => {
    it("every typed error is a KokioError with a stable code and its own name", () => {
        const cases: Array<[KokioError, string, string]> = [
            [new NullOrUndefinedValueError(), "NULL_OR_UNDEFINED_VALUE", "NullOrUndefinedValueError"],
            [new MissingSmartWalletError(), "MISSING_SMART_WALLET", "MissingSmartWalletError"],
            [new MissingEOAWalletError(), "MISSING_EOA_WALLET", "MissingEOAWalletError"],
            [new InvalidClientError(), "INVALID_CLIENT", "InvalidClientError"],
            [new UnsupportedChainError(999), "UNSUPPORTED_CHAIN", "UnsupportedChainError"],
            [new UnconfiguredChainError(1), "UNCONFIGURED_CHAIN", "UnconfiguredChainError"],
        ];
        for (const [err, code, name] of cases) {
            expect(err).toBeInstanceOf(KokioError);
            expect(err).toBeInstanceOf(Error);
            expect(err.code).toBe(code);
            expect(err.name).toBe(name);
        }
    });

    it("keeps messages matching the assertions the rest of the suite relies on", () => {
        expect(new MissingSmartWalletError().message).toMatch(/smart wallet/i);
        expect(new MissingEOAWalletError().message).toMatch(/EOA/i);
        expect(new UnsupportedChainError(999999).message).toMatch(/Unsupported chain id 999999/);
        expect(new UnconfiguredChainError(1).message).toMatch(/not yet configured/);
    });

    it("CounterfactualMismatchError carries both addresses and a descriptive message", () => {
        const off = "0x1111111111111111111111111111111111111111" as const;
        const on = "0x2222222222222222222222222222222222222222" as const;
        const err = new CounterfactualMismatchError(off, on);
        expect(err.offChain).toBe(off);
        expect(err.onChain).toBe(on);
        expect(err.message).toMatch(/Counterfactual address mismatch/);
    });
});

describe("decodeContractRevert", () => {
    it("decodes a custom error (with args) defined on a known ABI", () => {
        const implementation = "0x00000000000000000000000000000000000000ab" as const;
        const data = encodeErrorResult({
            abi: DeviceWalletFactory,
            errorName: "ERC1967InvalidImplementation",
            args: [implementation],
        });

        const decoded = decodeContractRevert(data);
        expect(decoded).not.toBeNull();
        expect(decoded?.errorName).toBe("ERC1967InvalidImplementation");
        // viem returns the address checksummed; compare case-insensitively.
        expect((decoded?.args[0] as string).toLowerCase()).toBe(implementation);
    });

    it("decodes a parameterless custom error", () => {
        const data = encodeErrorResult({ abi: DeviceWalletFactory, errorName: "FailedCall" });
        expect(decodeContractRevert(data)?.errorName).toBe("FailedCall");
    });

    it("returns null for an unrecognised selector", () => {
        expect(decodeContractRevert("0xdeadbeef")).toBeNull();
    });

    it("returns null for non-hex or too-short data", () => {
        expect(decodeContractRevert(toHex("x"))).toBeNull();
        expect(decodeContractRevert("0x")).toBeNull();
    });
});

describe("decodeContractRevert for errors only ProtocolAdmin or PaymentAdapter define", () => {
    it.each([
        [ProtocolAdmin, "AccessControlUnauthorizedAccount", ["0x0000000000000000000000000000000000000001", toHex(1, { size: 32 })]],
        [ProtocolAdmin, "TimelockUnexpectedOperationState", [toHex(1, { size: 32 }), toHex(2, { size: 32 })]],
        [PaymentAdapter, "AssetNotAllowed", [toHex(3, { size: 32 })]],
        [PaymentAdapter, "SettlementNotFunded", [5n, 4n]],
    ] as const)("decodes %$", (abi, errorName, args) => {
        const data = encodeErrorResult({ abi, errorName, args } as never);
        expect(decodeContractRevert(data)?.errorName).toBe(errorName);
    });
});

describe("ContractRevertError", () => {
    it("decodes recognised revert data into a readable message", () => {
        const data = encodeErrorResult({ abi: DeviceWalletFactory, errorName: "FailedCall" });
        const err = new ContractRevertError(data);
        expect(err).toBeInstanceOf(KokioError);
        expect(err.code).toBe("CONTRACT_REVERT");
        expect(err.data).toBe(data);
        expect(err.decoded?.errorName).toBe("FailedCall");
        expect(err.message).toMatch(/FailedCall/);
    });

    it("falls back to raw data when the selector is unrecognised", () => {
        const err = new ContractRevertError("0xdeadbeef");
        expect(err.decoded).toBeNull();
        expect(err.message).toMatch(/unrecognised data 0xdeadbeef/);
    });
});

describe("toContractRevertError", () => {
    it("decodes the ContractFunctionRevertedError buried in viem's error chain", () => {
        const data = encodeErrorResult({ abi: DeviceWalletFactory, errorName: "FailedCall" });
        const revert = new ContractFunctionRevertedError({
            abi: DeviceWalletFactory,
            data,
            functionName: "postCreateAccount",
        });
        // writeContract wraps the revert in further BaseErrors before it reaches the caller.
        const thrown = new BaseError("The contract function reverted", { cause: revert });

        const err = toContractRevertError(thrown);
        expect(err).toBeInstanceOf(ContractRevertError);
        expect(err?.decoded?.errorName).toBe("FailedCall");
        expect(err?.data).toBe(data);
    });

    it("decodes the revert a bundler reports while estimating a user operation", () => {
        const data = encodeErrorResult({ abi: DeviceWalletFactory, errorName: "FailedCall" });
        // Alto, and Pimlico which runs it, put the data only in the message (code -32521).
        const thrown = new BaseError("RPC Request failed.", {
            details: `UserOperation reverted during simulation with reason: ${data}`,
        });

        const err = toContractRevertError(thrown);
        expect(err?.decoded?.errorName).toBe("FailedCall");
        expect(err?.data).toBe(data);
    });

    it("returns null for an error that isn't a viem BaseError", () => {
        expect(toContractRevertError(new Error("network down"))).toBeNull();
    });

    it("returns null for a BaseError with no revert in its cause chain", () => {
        expect(toContractRevertError(new BaseError("timed out"))).toBeNull();
    });
});

describe("writeContractOrThrow", () => {
    // Every admin write goes through here, so this is where they all pick up the code.
    it("appends the Base builder code to the write", async () => {
        const client = makeMockWalletClient({ chainId: 84532, account: "0x00000000000000000000000000000000000e0a01" });

        await writeContractOrThrow(client, {
            address: "0x00000000000000000000000000000000000fac01",
            account: client.account!,
            chain: undefined,
            abi: DeviceWalletFactory,
            functionName: "createAccount",
            args: ["Device_11", [toHex(1n, { size: 32 }), toHex(2n, { size: 32 })], 1n],
        });

        const write = client.writeContract as ReturnType<typeof vi.fn>;
        expect(write.mock.calls[0][0].dataSuffix).toBe(BASE_BUILDER_CODE_SUFFIX);
    });
});
