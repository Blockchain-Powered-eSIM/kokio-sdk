import {
    Abi,
    Account,
    BaseError,
    Chain,
    ContractFunctionArgs,
    ContractFunctionName,
    ContractFunctionRevertedError,
    decodeErrorResult,
    Hex,
    isHex,
    WalletClient,
    WriteContractParameters,
    WriteContractReturnType,
} from "viem";
import {
    DeviceWallet,
    DeviceWalletFactory,
    ESIMWallet,
    ESIMWalletFactory,
    LazyWalletRegistry,
    P256Verifier,
    Registry,
    RegistryHelper,
    ProtocolAdmin,
    PaymentAdapter,
} from "../abis/index.js";
import { _chainId, _getChainSpecificConstants } from "./constants.js";

/**
 * Base class for every error the Kokio SDK throws deliberately. Consumers can
 * `instanceof KokioError` to distinguish SDK-originated failures from viem /
 * bundler / network errors, and switch on `code` for programmatic handling.
 */
export class KokioError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = new.target.name;
        this.code = code;
        // Restore the prototype chain when compiling down to ES5 targets.
        Object.setPrototypeOf(this, new.target.prototype);
    }
}

/** A required value was null, undefined, or empty. */
export class NullOrUndefinedValueError extends KokioError {
    constructor(message = "Null or undefined value provided") {
        super("NULL_OR_UNDEFINED_VALUE", message);
    }
}

/** The client has no smart-wallet (ERC-4337) account associated. */
export class MissingSmartWalletError extends KokioError {
    constructor(message = "Client does not have a smart wallet account associated") {
        super("MISSING_SMART_WALLET", message);
    }
}

/** The client has no EOA account associated. */
export class MissingEOAWalletError extends KokioError {
    constructor(message = "Client does not have an EOA wallet associated") {
        super("MISSING_EOA_WALLET", message);
    }
}

/** No client/signer instance was supplied where one was required. */
export class InvalidClientError extends KokioError {
    constructor(message = "Invalid Signer or Provider instance") {
        super("INVALID_CLIENT", message);
    }
}

/** The requested chain id is not known to the SDK at all. */
export class UnsupportedChainError extends KokioError {
    constructor(chainID: number) {
        super(
            "UNSUPPORTED_CHAIN",
            `Unsupported chain id ${chainID}. Kokio SDK has no configuration for this chain.`,
        );
    }
}

/** The chain is known but its factory address book is still '0x' placeholders. */
export class UnconfiguredChainError extends KokioError {
    constructor(chainID: number) {
        super(
            "UNCONFIGURED_CHAIN",
            `Chain id ${chainID} is not yet configured (factory addresses are '0x' placeholders). ` +
                `Deploy the contracts and populate its address book before using this chain.`,
        );
    }
}

/**
 * The off-chain counterfactual address diverged from the factory's on-chain
 * `getCounterFactualAddress` view - a signal that the pinned BeaconProxy
 * bytecode or CREATE2 encoding has drifted from the deployed contracts.
 */
export class CounterfactualMismatchError extends KokioError {
    readonly offChain: Hex;
    readonly onChain: Hex;

    constructor(offChain: Hex, onChain: Hex) {
        super(
            "COUNTERFACTUAL_MISMATCH",
            `Counterfactual address mismatch: SDK computed ${offChain} but the factory ` +
                `returned ${onChain}. The pinned BeaconProxy bytecode or CREATE2 encoding ` +
                `is out of sync with the deployed contracts.`,
        );
        this.offChain = offChain;
        this.onChain = onChain;
    }
}

/**
 * A batch size outside what the contract accepts. Both paginated calls refuse a
 * request above their cap rather than clamping it, so this is caught locally to
 * save the caller a reverted transaction.
 */
export class BatchSizeOutOfRangeError extends KokioError {
    readonly requested: bigint;
    readonly max: bigint;

    constructor(what: string, requested: bigint, max: bigint) {
        super(
            "BATCH_SIZE_OUT_OF_RANGE",
            `${what} must be between 1 and ${max}, got ${requested}.`,
        );
        this.requested = requested;
        this.max = max;
    }
}

/**
 * A deposit was passed to a lazy deployment that turned out to be a resume. Only
 * the first batch is payable and it already took the deposit, so carrying on
 * would fund the device with less than the caller asked for.
 */
export class DepositOnResumeError extends KokioError {
    readonly deviceUniqueIdentifier: string;
    readonly depositAmount: bigint;

    constructor(deviceUniqueIdentifier: string, depositAmount: bigint) {
        super(
            "DEPOSIT_ON_RESUME",
            `Device ${deviceUniqueIdentifier} is already part-deployed, so its deposit was taken by ` +
                `the first batch. Retry with a deposit of 0 rather than ${depositAmount}.`,
        );
        this.deviceUniqueIdentifier = deviceUniqueIdentifier;
        this.depositAmount = depositAmount;
    }
}

/**
 * History was aimed at an eSIM this registry never deployed a wallet for. That
 * lookup is the whole authorisation on chain, so it cannot be worked around.
 */
export class ESIMWalletNotLazyDeployedError extends KokioError {
    readonly eSIMIdentifier: string;

    constructor(eSIMIdentifier: string) {
        super(
            "ESIM_WALLET_NOT_LAZY_DEPLOYED",
            `No lazily deployed eSIM wallet for identifier ${eSIMIdentifier}.`,
        );
        this.eSIMIdentifier = eSIMIdentifier;
    }
}

/**
 * A batch landed but its receipt carried no event from the lazy registry. The
 * loop reads its position from that event, so it cannot continue without one.
 */
export class MissingBatchEventError extends KokioError {
    readonly hash: Hex;

    constructor(eventName: string, hash: Hex) {
        super(
            "MISSING_BATCH_EVENT",
            `Transaction ${hash} emitted no ${eventName} event from the lazy registry.`,
        );
        this.hash = hash;
    }
}

/**
 * A batch reported work outstanding but did none of it. Nothing on chain should
 * produce this; it stops the loop rather than letting it spin.
 */
export class StalledBatchError extends KokioError {
    readonly hash: Hex;
    readonly remaining: bigint;

    constructor(hash: Hex, remaining: bigint) {
        super(
            "STALLED_BATCH",
            `Transaction ${hash} made no progress with ${remaining} still outstanding.`,
        );
        this.hash = hash;
        this.remaining = remaining;
    }
}

/** An address argument is malformed, zero, or the same as the other side of the transfer. */
export class InvalidAddressError extends KokioError {
    readonly value: string;

    constructor(what: string, value: string, reason: string) {
        super("INVALID_ADDRESS", `${what} ${value} ${reason}.`);
        this.value = value;
    }
}

/** A currency symbol is empty or does not fit the contracts' 32-byte symbol. */
export class InvalidSymbolError extends KokioError {
    readonly symbol: string;

    constructor(symbol: string) {
        super("INVALID_SYMBOL", `Symbol "${symbol}" must be 1 to 32 bytes long.`);
        this.symbol = symbol;
    }
}

/**
 * The payment adapter cannot have taken this symbol as an onchain payment:
 * `NOT_REGISTERED` if it was never added, `NOT_ONCHAIN` for fiat and non-EVM
 * entries, which have no token address.
 */
export class TokenNotAcceptedError extends KokioError {
    readonly symbol: string;
    readonly reason: "NOT_REGISTERED" | "NOT_ONCHAIN";

    constructor(symbol: string, reason: "NOT_REGISTERED" | "NOT_ONCHAIN") {
        super(
            "TOKEN_NOT_ACCEPTED",
            reason === "NOT_REGISTERED"
                ? `Symbol "${symbol}" is not registered on the payment adapter.`
                : `Symbol "${symbol}" has no token address on the payment adapter, so it cannot be paid onchain.`,
        );
        this.symbol = symbol;
        this.reason = reason;
    }
}

/** The registry has no record of this address as an eSIM wallet. */
export class NotAProtocolESIMWalletError extends KokioError {
    readonly address: string;

    constructor(address: string) {
        super("NOT_A_PROTOCOL_ESIM_WALLET", `${address} is not an eSIM wallet the registry knows.`);
        this.address = address;
    }
}

/** No mined transaction with this hash on the client's chain. */
export class UnknownTransactionError extends KokioError {
    readonly hash: Hex;

    constructor(hash: Hex) {
        super("UNKNOWN_TRANSACTION", `No mined transaction ${hash} on this chain.`);
        this.hash = hash;
    }
}

/** The transaction was mined but reverted, so nothing in it moved. */
export class TransactionRevertedError extends KokioError {
    readonly hash: Hex;

    constructor(hash: Hex) {
        super("TRANSACTION_REVERTED", `Transaction ${hash} reverted.`);
        this.hash = hash;
    }
}

/**
 * A receipt passed in is from a block the chain no longer has at that height,
 * so it was reorged out. The payment may have landed again elsewhere.
 */
export class ReceiptNotCanonicalError extends KokioError {
    readonly hash: Hex;
    readonly blockHash: Hex;

    constructor(hash: Hex, blockHash: Hex) {
        super(
            "RECEIPT_NOT_CANONICAL",
            `The receipt for ${hash} is from block ${blockHash}, which is no longer on the chain. Check again by hash.`,
        );
        this.hash = hash;
        this.blockHash = blockHash;
    }
}

/** The address does not answer `decimals()` and `totalSupply()` like an ERC-20. */
export class NotAnERC20TokenError extends KokioError {
    readonly token: string;

    constructor(token: string) {
        super("NOT_AN_ERC20_TOKEN", `${token} is not an ERC-20 token on this chain.`);
        this.token = token;
    }
}

/**
 * A purchase's adapter event and eSIM wallet event disagree or do not pair up.
 * The current contracts always emit them together, so this means they changed.
 */
export class UnmatchedPaymentEventsError extends KokioError {
    readonly hash: Hex;

    constructor(hash: Hex) {
        super("UNMATCHED_PAYMENT_EVENTS", `Transaction ${hash} has payment events that do not pair up.`);
        this.hash = hash;
    }
}

/** A cent figure too large for the uint64 the contracts price in. */
export class PriceOutOfRangeError extends KokioError {
    readonly priceUSDCents: bigint;

    constructor(priceUSDCents: bigint) {
        super("PRICE_OUT_OF_RANGE", `${priceUSDCents} cents does not fit the contracts' uint64 price.`);
        this.priceUSDCents = priceUSDCents;
    }
}

/**
 * An admin purchase priced above what the eSIM wallet's owner still allows the
 * admin key to charge. Thrown before sending, since the contract would revert
 * with `AdminAllowanceExceeded`. The owner raises it with `setAdminAllowanceUSDCents`.
 */
export class AdminAllowanceExceededError extends KokioError {
    readonly priceUSDCents: bigint;
    readonly remainingUSDCents: bigint;

    constructor(priceUSDCents: bigint, remainingUSDCents: bigint) {
        super(
            "ADMIN_ALLOWANCE_EXCEEDED",
            `${priceUSDCents} cents is more than the ${remainingUSDCents} cents the owner still allows the admin to charge.`,
        );
        this.priceUSDCents = priceUSDCents;
        this.remainingUSDCents = remainingUSDCents;
    }
}

/**
 * A payment reference that is not 32 bytes, has an empty order part, or
 * carries a tag this SDK cannot write over or read back.
 */
export class InvalidPaymentReferenceError extends KokioError {
    readonly reference: string;

    constructor(reference: string, reason: string) {
        super("INVALID_PAYMENT_REFERENCE", `Payment reference "${reference}" ${reason}.`);
        this.reference = reference;
    }
}

/**
 * A coupon that covers none or all of the price. Neither is a split: a coupon
 * covering the whole price is a full-coupon order with a single reference.
 */
export class CouponSplitOutOfRangeError extends KokioError {
    readonly couponUSDCents?: bigint;
    readonly priceUSDCents: bigint;

    constructor(couponUSDCents: bigint | undefined, priceUSDCents: bigint) {
        super("COUPON_SPLIT_OUT_OF_RANGE", `A coupon of ${couponUSDCents} cents does not split a price of ${priceUSDCents} cents.`);
        this.couponUSDCents = couponUSDCents;
        this.priceUSDCents = priceUSDCents;
    }
}

// Every ABI that can surface a custom error from an on-chain revert. viem's
// `decodeErrorResult` walks each ABI's `error` fragments to match the 4-byte
// selector in the revert data.
const REVERTABLE_ABIS = [
    DeviceWallet,
    DeviceWalletFactory,
    ESIMWallet,
    ESIMWalletFactory,
    LazyWalletRegistry,
    P256Verifier,
    Registry,
    RegistryHelper,
    ProtocolAdmin,
    PaymentAdapter,
] as const;

export interface DecodedRevert {
    errorName: string;
    args: readonly unknown[];
}

/**
 * Best-effort decode of raw revert data (the ABI-encoded `Error(string)`,
 * `Panic(uint256)`, or a contract custom error) against the known Kokio ABIs.
 * Returns `null` when the selector matches none of them.
 */
export const decodeContractRevert = (data: Hex): DecodedRevert | null => {
    if (!isHex(data) || data.length < 10) return null;

    for (const abi of REVERTABLE_ABIS) {
        try {
            const decoded = decodeErrorResult({ abi, data });
            return { errorName: decoded.errorName, args: (decoded.args ?? []) as readonly unknown[] };
        } catch {
            // Selector not present in this ABI - try the next one.
        }
    }
    return null;
};

/**
 * A decoded on-chain revert. Carries the raw revert data plus, when the
 * selector was recognised, the decoded custom-error name and args.
 */
export class ContractRevertError extends KokioError {
    readonly data: Hex;
    readonly decoded: DecodedRevert | null;

    constructor(data: Hex) {
        const decoded = decodeContractRevert(data);
        super(
            "CONTRACT_REVERT",
            decoded
                ? `Contract reverted with ${decoded.errorName}(${decoded.args.map(String).join(", ")})`
                : `Contract reverted with unrecognised data ${data}`,
        );
        this.data = data;
        this.decoded = decoded;
    }
}

/**
 * Pulls a ContractRevertError out of an error thrown by viem, or `null` when
 * the error carries no revert data (a network failure, a rejected signature).
 */
export const toContractRevertError = (err: unknown): ContractRevertError | null => {
    if (!(err instanceof BaseError)) return null;

    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    if (revert instanceof ContractFunctionRevertedError && revert.raw) return new ContractRevertError(revert.raw);

    // A bundler rejects a reverting user operation while estimating its gas, and
    // puts the revert data only in the error message.
    const data = err.details?.match(/reverted during simulation with reason: (0x[0-9a-fA-F]+)/)?.[1];
    return data ? new ContractRevertError(data as Hex) : null;
};

/**
 * `client.writeContract`, but a revert comes back as a ContractRevertError
 * instead of viem's raw error chain. Its `decoded` is null when the selector
 * belongs to none of the Kokio contracts. Anything that is not a revert, such
 * as a network failure, is rethrown as-is. Every write carries the chain's builder code, if it has one.
 *
 * Mirrors `WalletClient["writeContract"]`'s own generics rather than reading
 * them off `Parameters<...>`, since that would collapse the per-call overload
 * (e.g. a payable function's `value` field) to a single, wrong shape.
 */
export const writeContractOrThrow = async <
    const abi extends Abi | readonly unknown[],
    functionName extends ContractFunctionName<abi, "payable" | "nonpayable">,
    args extends ContractFunctionArgs<abi, "payable" | "nonpayable", functionName>,
    chainOverride extends Chain | undefined = undefined,
>(
    client: WalletClient,
    request: WriteContractParameters<abi, functionName, args, Chain | undefined, Account | undefined, chainOverride>,
): Promise<WriteContractReturnType> => {
    const { builderCodeSuffix } = _getChainSpecificConstants(await _chainId(client), client.transport.url);
    try {
        // The spread loses the generic narrowing, so it is re-asserted to the input's type.
        return await client.writeContract({ ...request, dataSuffix: builderCodeSuffix } as typeof request);
    } catch (err) {
        throw toContractRevertError(err) ?? err;
    }
};
