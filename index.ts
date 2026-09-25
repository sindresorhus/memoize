import mimicFunction from 'mimic-function';

type AnyFunction = (...arguments_: readonly any[]) => unknown;
type Timer = ReturnType<typeof setTimeout>;

const maxTimeoutValue = 2_147_483_647;

const cacheStore = new WeakMap<AnyFunction, {
	cache: CacheLike<unknown, unknown>;
	getKey: (arguments_: readonly any[]) => unknown;
}>();
// Keyed by the cache rather than by the memoized function, so that a pending timer does not keep the memoized function alive. Memoized functions that share a cache also share its timers, which is correct for `memoizeClear()`, since it clears the whole cache.
const cacheTimerStore = new WeakMap<CacheLike<any, any>, Set<Timer>>();

export type CacheItem<ValueType> = {
	data: ValueType;

	/**
	When this entry expires, as an absolute `Date.now()` timestamp, or `Infinity` if it never expires.

	A point in time, unlike the `maxAge` option, which is a duration in milliseconds.

	A `cache` implementation must store and return this value unchanged. One that serializes with `JSON.stringify` must handle `Infinity` itself, since `JSON.stringify` turns it into `null`, and an entry read back with a `null` `maxAge` counts as expired.
	*/
	maxAge: number;
};

export type CacheLike<KeyType, ValueType> = {
	get: (key: KeyType) => CacheItem<ValueType> | undefined;
	set: (key: KeyType, value: CacheItem<ValueType>) => void;
	delete: (key: KeyType) => void;
	clear?: () => void;

	/**
	Read an entry for an expiry check without updating cache statistics or recency.

	@example key => storage.get(key)
	*/
	peek?: (key: KeyType) => CacheItem<ValueType> | undefined;
};

export type Options<
	FunctionToMemoize extends AnyFunction,
	CacheKeyType,
> = {
	/**
	Milliseconds until the cache entry expires. A function receives the same arguments as the memoized function and returns the duration.

	- `0` or a negative finite value: Do not cache the result
	- `Infinity`: Cache indefinitely (no expiration)
	- Positive finite number: Cache for the specified milliseconds

	A function that returns `undefined` uses the default of `Infinity`. Invalid values such as `NaN`, `-Infinity`, or durations above the `setTimeout` limit of `2147483647` throw.

	@default Infinity
	@example date => date < new Date() ? Infinity : 60_000
	*/
	readonly maxAge?: number | ((...arguments_: Parameters<FunctionToMemoize>) => number | undefined);

	/**
	Determines the cache key from the function arguments. By default, **only the first argument is considered**, using the same equality as `Map` keys. `NaN` matches itself, and objects and functions match by identity.

	A `cacheKey` function can return any type supported by `Map` (or whatever structure you use in the `cache` option).

	Cache **all** the arguments by value with `JSON.stringify`, if they are compatible:

	```
	import memoize from 'memoize';

	memoize(function_, {cacheKey: JSON.stringify});
	```

	Or use a more full-featured serializer like [serialize-javascript](https://github.com/yahoo/serialize-javascript), which adds support for `RegExp`, `Date`, and so on:

	```
	import memoize from 'memoize';
	import serializeJavascript from 'serialize-javascript';

	memoize(function_, {cacheKey: serializeJavascript});
	```

	@default arguments_ => arguments_[0]
	@example arguments_ => JSON.stringify(arguments_)
	*/
	readonly cacheKey?: (arguments_: Parameters<FunctionToMemoize>) => CacheKeyType;

	/**
	Custom storage with synchronous methods. Provide `.get(key)`, `.set(key, value)`, and `.delete(key)`. `.clear()` and `.peek(key)` are optional. Examples include `WeakMap` and [`quick-lru`](https://github.com/sindresorhus/quick-lru).

	Store and return `{data, maxAge}` unchanged. The entry’s `maxAge` is an absolute `Date.now()` timestamp or `Infinity`. Preserve `Infinity` when using JSON, which encodes it as `null` (expired).

	Entries that `memoize()` writes with a finite `maxAge` are deleted by a timer, which reads the entry first to make sure it was not replaced. The timer uses `.peek(key)` when available, so that the read does not change recency or statistics, and otherwise `.get(key)`. It ignores exceptions from the cache. Other expired entries, such as preseeded ones, are deleted when they are read.

	A pending timer keeps the cache and the key in memory until it fires or `memoizeClear()` cancels it, even with a `WeakMap`. Timers do not survive a restart, so for persistent storage, also use the storage’s own expiry mechanism.

	@default new Map()
	@example new WeakMap()
	*/
	readonly cache?: CacheLike<CacheKeyType, ReturnType<FunctionToMemoize>>;
};

function getValidCacheItem<KeyType, ValueType>(
	cache: CacheLike<KeyType, ValueType>,
	key: KeyType,
): CacheItem<ValueType> | undefined {
	const item = cache.get(key);
	if (!item) {
		return undefined;
	}

	// The `Infinity` check is not needed for correctness. It avoids `Date.now()` for entries that never expire, which is the default, and reading the clock is most of the cost of a cache hit.
	if (item.maxAge !== Infinity && item.maxAge <= Date.now()) {
		cache.delete(key);
		return undefined;
	}

	return item;
}

// A `maxAge` function can return `undefined` to use the default of `Infinity`. A default parameter still lets validation reject `null`.
function validateMaxAge(source: 'option' | 'function result', value = Infinity): number {
	if (value === Infinity) {
		return value;
	}

	if (!Number.isFinite(value)) {
		throw new TypeError(source === 'option'
			? 'The `maxAge` option must be a finite number, `0`, or `Infinity`.'
			: 'The `maxAge` function must return a finite number, `0`, or `Infinity`.');
	}

	if (value > maxTimeoutValue) {
		throw new TypeError(`The \`maxAge\` ${source} cannot exceed ${maxTimeoutValue}.`);
	}

	return value;
}

// This must stay outside `memoize()`. Closures created in the same scope share one context, so a timer callback created in there could keep `function_` alive for the whole `maxAge`, and with it the receiver of a decorated method.
function scheduleEviction<KeyType, ValueType>(
	cache: CacheLike<KeyType, ValueType>,
	key: KeyType,
	expiresIn: number,
	expiresAt: number,
): void {
	const timer: Timer = setTimeout(() => {
		cacheTimerStore.get(cache)?.delete(timer);

		try {
			// The entry may have been replaced since this timer was scheduled, so only delete it if it still has the same expiry. Comparing timestamps, rather than the entry itself, also works for caches that serialize entries. Comparing with the expiry, rather than the current time, is not affected by clock changes.
			const item = cache.peek ? cache.peek(key) : cache.get(key);
			if (item?.maxAge === expiresAt) {
				cache.delete(key);
			}
		} catch {
			// A custom cache can throw, and an exception in a timer would crash the process. A later read still removes the expired entry.
		}
	}, expiresIn);

	(timer as any).unref?.();

	const timers = cacheTimerStore.get(cache) ?? new Set<Timer>();
	timers.add(timer);
	cacheTimerStore.set(cache, timers);
}

function getPropertyDescriptor(object: WeakKey, property: string | symbol): PropertyDescriptor | undefined {
	let currentObject: WeakKey | undefined = object;

	while (currentObject) {
		const descriptor = Object.getOwnPropertyDescriptor(currentObject, property);
		if (descriptor) {
			return descriptor;
		}

		const prototype: unknown = Object.getPrototypeOf(currentObject);
		currentObject = prototype === null ? undefined : prototype;
	}

	return undefined;
}

// The options are documented on the `Options` type, which is where they belong, so this block does not repeat each one.
// eslint-disable-next-line jsdoc/require-param
/**
[Memoize](https://en.wikipedia.org/wiki/Memoization) functions - An optimization used to speed up consecutive function calls by caching the result of calls with identical input.

@param function_ - The function to be memoized.

@example
```
import memoize from 'memoize';

let index = 0;
const counter = () => ++index;
const memoized = memoize(counter);

memoized('foo');
//=> 1

// Cached as it's the same argument
memoized('foo');
//=> 1

// Not cached anymore as the arguments changed
memoized('bar');
//=> 2

memoized('bar');
//=> 2
```
*/
export default function memoize<
	FunctionToMemoize extends AnyFunction,
	CacheKeyType,
>(
	function_: FunctionToMemoize,
	{
		cacheKey,
		cache = new Map(),
		maxAge = Infinity,
	}: Options<FunctionToMemoize, CacheKeyType> = {},
): FunctionToMemoize {
	// Report an invalid option here rather than on the first call. The result of a `maxAge` function can differ between calls, so it is validated on each cache miss instead.
	if (typeof maxAge !== 'function') {
		validateMaxAge('option', maxAge);
	}

	const getKey = cacheKey ?? ((arguments_: Parameters<FunctionToMemoize>) => arguments_[0] as CacheKeyType);

	const memoized = function (this: any, ...arguments_: Parameters<FunctionToMemoize>): ReturnType<FunctionToMemoize> {
		const key = getKey(arguments_);

		const cacheItem = getValidCacheItem(cache, key);
		if (cacheItem) {
			return cacheItem.data;
		}

		const result = function_.apply(this, arguments_) as ReturnType<FunctionToMemoize>;

		const expiresIn = typeof maxAge === 'function' ? validateMaxAge('function result', maxAge(...arguments_)) : maxAge;
		if (expiresIn <= 0) {
			return result; // Do not cache
		}

		// The timer finds its entry by this exact timestamp, so calculate it only once. It is `Infinity` when `expiresIn` is.
		const expiresAt = Date.now() + expiresIn;

		cache.set(key, {
			data: result,
			maxAge: expiresAt,
		});

		if (expiresIn !== Infinity) {
			scheduleEviction(cache, key, expiresIn, expiresAt);
		}

		return result;
	} as FunctionToMemoize;

	mimicFunction(memoized, function_, {
		ignoreNonConfigurable: true,
	});

	cacheStore.set(memoized, {
		cache: cache as CacheLike<unknown, unknown>,
		getKey: getKey as (arguments_: readonly any[]) => unknown,
	});

	return memoized;
}

/**
Return a [decorator](https://github.com/tc39/proposal-decorators) to memoize class methods, static class methods, or getters.

@example
```
import {memoizeDecorator} from 'memoize';

class Example {
	index = 0

	@memoizeDecorator()
	counter() {
		return ++this.index;
	}
}

class ExampleWithOptions {
	index = 0

	@memoizeDecorator({maxAge: 1000})
	counter() {
		return ++this.index;
	}
}

class ExampleWithGetter {
	@memoizeDecorator()
	get value() {
		return expensiveComputation();
	}
}
```

Supports methods with public names and both public and `#private` getters.

@param options - Same as the options for `memoize()`, except `cache`, which is not supported: each receiver is memoized separately with its own `Map`, as a shared cache would let one instance be served another instance's result.
*/
export function memoizeDecorator<
	FunctionToMemoize extends AnyFunction,
	CacheKeyType,
>(options: Omit<Options<FunctionToMemoize, CacheKeyType>, 'cache'> & {cache?: undefined} = {}) {
	// A decorated member needs a separate cache for each receiver. The type forbids a shared cache, and this check also rejects one from JavaScript.
	if ((options as {cache?: unknown}).cache !== undefined) {
		throw new TypeError('The `cache` option is not supported by `memoizeDecorator()`, which memoizes each receiver separately.');
	}

	function decorator<This, ArgumentsType extends readonly unknown[], ReturnValueType>(
		target: (this: This, ...arguments_: ArgumentsType) => ReturnValueType,
		context: ClassMethodDecoratorContext<This, typeof target>,
	): typeof target;
	function decorator<This, ReturnValueType>(
		target: (this: This) => ReturnValueType,
		context: ClassGetterDecoratorContext<This, ReturnValueType>,
	): (this: This) => ReturnValueType;
	function decorator(
		target: AnyFunction,
		context: ClassMethodDecoratorContext | ClassGetterDecoratorContext,
	) {
		// The types only allow methods and getters, but JavaScript can apply the decorator to any class member. Read `kind` as a plain string so the error can name it.
		const kind = context.kind as string;
		if (kind !== 'method' && kind !== 'getter') {
			throw new TypeError(`The \`memoizeDecorator\` method decorator only supports methods and getters, but was applied to \`${kind}\`.`);
		}

		if (context.kind === 'method' && context.private) {
			throw new TypeError('The `memoizeDecorator` method decorator does not support private methods.');
		}

		const memoizedFunctions = new WeakMap<WeakKey, FunctionToMemoize>();

		const getMemoized = (receiver: WeakKey): FunctionToMemoize => {
			let memoized = memoizedFunctions.get(receiver);
			if (!memoized) {
				memoized = memoize(target.bind(receiver) as FunctionToMemoize, options);
				// `Function#bind` renames the function to `bound <name>`, and `memoize()` copies that name, so restore the original.
				Object.defineProperty(memoized, 'name', {value: target.name, configurable: true});
				memoizedFunctions.set(receiver, memoized);
			}

			return memoized;
		};

		if (context.kind === 'getter') {
			return function (this: WeakKey) {
				return getMemoized(this)();
			};
		}

		// Subclasses inherit static methods, so this is a getter that gives each class its own memoized method.
		const installStaticMethodGetter = (receiver: Record<PropertyKey, unknown>): void => {
			Object.defineProperty(receiver, context.name, {
				configurable: true,
				enumerable: false,
				get() {
					const currentReceiver = this as Record<PropertyKey, unknown>;
					if (
						currentReceiver !== receiver
						&& Object.getPrototypeOf(currentReceiver) === receiver
						&& !Object.hasOwn(currentReceiver, context.name)
					) {
						installStaticMethodGetter(currentReceiver);
					}

					return getMemoized(currentReceiver);
				},
			});
		};

		const decoratedMethod = function (this: WeakKey, ...arguments_: Parameters<FunctionToMemoize>): ReturnType<FunctionToMemoize> {
			return getMemoized(this)(...arguments_) as ReturnType<FunctionToMemoize>;
		} as FunctionToMemoize;

		mimicFunction(decoratedMethod, target, {
			ignoreNonConfigurable: true,
		});

		context.addInitializer(function () {
			const receiver = this as Record<PropertyKey, unknown>;
			// Checking the descriptor preserves outer decorators and avoids invoking an overriding accessor while `super()` is still running.
			const lookupStart = context.static ? receiver : Object.getPrototypeOf(receiver) as WeakKey;
			const descriptor = getPropertyDescriptor(lookupStart, context.name);
			if (descriptor?.value !== decoratedMethod) {
				return;
			}

			if (context.static) {
				installStaticMethodGetter(receiver);
			} else {
				Object.defineProperty(receiver, context.name, {
					configurable: true,
					enumerable: false,
					value: getMemoized(receiver),
					writable: true,
				});
			}
		});

		return decoratedMethod;
	}

	return decorator;
}

/**
Clear all cached data of a memoized function.

@param function_ - The memoized function.
*/
export function memoizeClear(function_: AnyFunction): void {
	const entry = cacheStore.get(function_);
	if (!entry) {
		throw new TypeError('Can\'t clear a function that was not memoized!');
	}

	const {cache} = entry;
	if (typeof cache.clear !== 'function') {
		throw new TypeError('The cache Map can\'t be cleared!');
	}

	// Clear the cache first. If it throws, the entries that remain still need their timers.
	cache.clear();

	for (const timer of cacheTimerStore.get(cache) ?? []) {
		clearTimeout(timer);
	}

	cacheTimerStore.delete(cache);
}

/**
Check if a specific set of arguments is cached for a memoized function.

@param function_ - The memoized function.
@param arguments_ - The arguments to check.
@returns `true` if the arguments are cached and not expired, `false` otherwise.

Uses the same argument processing as the memoized function, including any custom `cacheKey` function.

@example
```
import memoize, {memoizeIsCached} from 'memoize';

const expensive = memoize((a, b) => a + b, {cacheKey: JSON.stringify});
expensive(1, 2);

memoizeIsCached(expensive, 1, 2);
//=> true

memoizeIsCached(expensive, 3, 4);
//=> false
```
*/
// `memoizeIsCached` is public API and cannot be renamed to satisfy a linter.
// eslint-disable-next-line unicorn/consistent-boolean-name
export function memoizeIsCached<FunctionToMemoize extends AnyFunction>(
	function_: FunctionToMemoize,
	...arguments_: Parameters<FunctionToMemoize>
): boolean {
	const entry = cacheStore.get(function_);
	if (!entry) {
		return false;
	}

	const {getKey, cache} = entry;
	const item = getValidCacheItem(cache, getKey(arguments_));
	return item !== undefined;
}
