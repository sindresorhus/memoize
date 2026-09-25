/* eslint-disable node-test/no-duplicate-assertions -- Calling a memoized function twice and asserting the same result is the behaviour under test, not a repeated assertion. */
/* eslint-disable node-test/no-conditional-assertion -- Several tests are table-driven over a list of bad option values. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout} from 'node:timers/promises';
import serializeJavascript from 'serialize-javascript';
import memoize, {memoizeClear, memoizeIsCached, type CacheItem} from './index.js';

// A cache that serializes, the way a persistent cache such as Redis or SQLite would, so `get` hands back a fresh object and entry identity is not preserved across a read.
const createSerializingCache = () => {
	const store = new Map<string, string>();

	return {
		store,
		get(key: string) {
			const raw = store.get(key);
			return raw === undefined ? undefined : JSON.parse(raw) as CacheItem<number>;
		},
		set(key: string, value: CacheItem<number>) {
			store.set(key, JSON.stringify(value));
		},
		delete(key: string) {
			return store.delete(key);
		},
		clear() {
			store.clear();
		},
	};
};

const trackCacheReads = <KeyType, ValueType>(cache: Map<KeyType, CacheItem<ValueType>>) => {
	const get = cache.get.bind(cache);
	let reads = 0;
	cache.get = key => {
		reads++;
		return get(key);
	};

	return () => reads;
};

// A `WeakRef` keeps its target alive until the end of the current job.
const collectGarbage = async () => {
	globalThis.gc!();
	await setTimeout(10);
	globalThis.gc!();
};

// `Date.now()` is a realtime clock, while `setTimeout` is scheduled on a monotonic one, so only moving the former can make the two disagree. Every test that does this has to be serial, so the override cannot leak into a concurrent one.
const withShiftedClock = async (offset: number, body: () => void | Promise<void>) => {
	const realNow = Date.now;
	Date.now = () => realNow() + offset;
	try {
		await body();
	} finally {
		Date.now = realNow;
	}
};

test('memoize', () => {
	let index = 0;
	const fixture = (a?: unknown, b?: unknown) => index++;
	const memoized = memoize(fixture);
	assert.equal(memoized(), 0);
	assert.equal(memoized(), 0);
	assert.equal(memoized(), 0);
	assert.equal(memoized(undefined), 0);
	assert.equal(memoized(undefined), 0);
	assert.equal(memoized('foo'), 1);
	assert.equal(memoized('foo'), 1);
	assert.equal(memoized('foo'), 1);
	assert.equal(memoized('foo', 'bar'), 1);
	assert.equal(memoized('foo', 'bar'), 1);
	assert.equal(memoized('foo', 'bar'), 1);
	assert.equal(memoized(1), 2);
	assert.equal(memoized(1), 2);
	assert.equal(memoized(null), 3);
	assert.equal(memoized(null), 3);
	assert.equal(memoized(fixture), 4);
	assert.equal(memoized(fixture), 4);
	assert.equal(memoized(true), 5);
	assert.equal(memoized(true), 5);

	// Ensure that functions are stored by reference and not by "value" (e.g. their `.toString()` representation)
	assert.equal(memoized(() => index++), 6);
	assert.equal(memoized(() => index++), 7);
});

test('cacheKey option', () => {
	let index = 0;
	const fixture = (..._arguments: any) => index++;
	const memoized = memoize(fixture, {cacheKey: ([firstArgument]) => String(firstArgument)});
	assert.equal(memoized(1), 0);
	assert.equal(memoized(1), 0);
	assert.equal(memoized('1'), 0);
	assert.equal(memoized('2'), 1);
	assert.equal(memoized(2), 1);
});

test('memoize with multiple non-primitive arguments', () => {
	let index = 0;
	const memoized = memoize((a?: unknown, b?: unknown, c?: unknown) => index++, {cacheKey: JSON.stringify});
	assert.equal(memoized(), 0);
	assert.equal(memoized(), 0);
	assert.equal(memoized({foo: true}, {bar: false}), 1);
	assert.equal(memoized({foo: true}, {bar: false}), 1);
	assert.equal(memoized({foo: true}, {bar: false}, {baz: true}), 2);
	assert.equal(memoized({foo: true}, {bar: false}, {baz: true}), 2);
});

test('memoize with regexp arguments', () => {
	let index = 0;
	const memoized = memoize((a?: unknown) => index++, {cacheKey: serializeJavascript});
	assert.equal(memoized(), 0);
	assert.equal(memoized(), 0);
	assert.equal(memoized(/Sindre Sorhus/v), 1);
	assert.equal(memoized(/Sindre Sorhus/v), 1);
	assert.equal(memoized(/Elvin Peng/v), 2);
	assert.equal(memoized(/Elvin Peng/v), 2);
});

test('memoize with Symbol arguments', () => {
	let index = 0;
	const argument1 = Symbol('fixture1');
	const argument2 = Symbol('fixture2');
	const memoized = memoize((a?: unknown) => index++);
	assert.equal(memoized(), 0);
	assert.equal(memoized(), 0);
	assert.equal(memoized(argument1), 1);
	assert.equal(memoized(argument1), 1);
	assert.equal(memoized(argument2), 2);
	assert.equal(memoized(argument2), 2);
});

test('default cache keys use Map equality', () => {
	let index = 0;
	const memoized = memoize((a?: unknown) => index++);

	// `Map` compares keys with SameValueZero, so `NaN` is a hit on itself. Under `===` it never would be, which is what the readme used to claim.
	assert.equal(memoized(NaN), 0);
	assert.equal(memoized(NaN), 0);

	// SameValueZero also treats `-0` and `+0` as the same key.
	assert.equal(memoized(-0), 1);
	// eslint-disable-next-line unicorn/no-useless-coercion, @typescript-eslint/no-unnecessary-type-conversion -- `+0` is the spelling under test, next to the `-0` above
	assert.equal(memoized(+0), 1);

	const objectKey = {value: 1};
	assert.equal(memoized(objectKey), 2);
	assert.equal(memoized(objectKey), 2);
	assert.equal(memoized({value: 1}), 3);
	assert.equal(index, 4);
});

test('maxAge option', async () => {
	let index = 0;
	const fixture = (a?: unknown) => index++;
	const memoized = memoize(fixture, {maxAge: 1000});
	assert.equal(memoized(1), 0);
	assert.equal(memoized(1), 0);
	await setTimeout(100);
	assert.equal(memoized(1), 0);
	await setTimeout(1000);
	assert.equal(memoized(1), 1);
});

test('maxAge option deletes old items', async () => {
	let index = 0;
	const fixture = (a?: unknown) => index++;
	const cache = new Map<number, number>();
	const deleted: number[] = [];
	const _delete = cache.delete.bind(cache);
	cache.delete = item => {
		deleted.push(item);
		return _delete(item);
	};

	const memoized = memoize(fixture, {maxAge: 1000, cache});
	assert.equal(memoized(1), 0);
	assert.equal(memoized(1), 0);
	assert.ok(cache.has(1));
	await setTimeout(100);
	assert.equal(memoized(1), 0);
	assert.equal(deleted.length, 0);
	await setTimeout(1000);
	assert.equal(memoized(1), 1);
	assert.equal(deleted.length, 1);
	assert.equal(deleted[0], 1);
});

test('maxAge items are deleted even if function throws', async () => {
	let index = 0;
	const fixture = (a?: unknown) => {
		if (index === 1) {
			throw new Error('failure');
		}

		return index++;
	};

	const cache = new Map();
	const memoized = memoize(fixture, {maxAge: 1000, cache});
	assert.equal(memoized(1), 0);
	assert.equal(memoized(1), 0);
	assert.equal(cache.size, 1);
	await setTimeout(100);
	assert.equal(memoized(1), 0);
	await setTimeout(1000);
	assert.throws(() => memoized(1), {message: 'failure'});
	assert.equal(cache.size, 0);
});

test('maxAge timer does not evict the entry that replaced an expired one', async () => {
	const cache = new Map();
	let index = 0;
	let callCount = 0;
	const memoized = memoize(() => index++, {cache, maxAge: () => (++callCount === 1 ? 10 : 60_000)});

	assert.equal(memoized(), 0);

	// Move the wall clock past the first entry's expiry while its eviction timer is still pending, so that the entry is lazily expired and replaced. Node's timers keep using the real clock, so the first timer still fires on time.
	await withShiftedClock(1000, () => {
		assert.equal(memoized(), 1);
	});

	assert.ok(memoizeIsCached(memoized));
	assert.equal(cache.size, 1);

	// The first entry's timer fires here and must leave its replacement alone.
	await setTimeout(50);
	assert.ok(memoizeIsCached(memoized));
	assert.equal(cache.size, 1);
	assert.equal(memoized(), 1);
});

test('maxAge timer does not evict a newer entry after the wall clock jumps forward', async () => {
	const cache = new Map();
	let index = 0;
	let maxAge = 100;
	const memoized = memoize(() => index++, {cache, maxAge: () => maxAge});

	assert.equal(memoized(), 0);

	// Replace the entry while the first entry's timer is still pending, with a `maxAge` long enough that the replacement is still live when that timer fires.
	cache.delete(undefined);
	maxAge = 60_000;
	assert.equal(memoized(), 1);

	// The clock then steps forward, after the replacement's expiry was stamped. A timer that judged the replacement against the clock would now see it as long expired and delete it seconds into a minute-long entry. Nothing may read the cache inside the window, or that read would expire the entry legitimately.
	await withShiftedClock(3_600_000, async () => {
		await setTimeout(300);
	});

	assert.equal(cache.size, 1);
	assert.equal(cache.get(undefined).data, 1);
	assert.equal(memoized(), 1);
});

test('maxAge timer does not evict a live replacement after the wall clock moves backward', async () => {
	const {store, ...cache} = createSerializingCache();
	let calls = 0;
	const memoized = memoize((key: string) => ++calls, {cache, maxAge: () => calls === 1 ? 30 : 60_000});

	await withShiftedClock(3_600_000, () => {
		assert.equal(memoized('key'), 1);
	});
	cache.delete('key');
	assert.equal(memoized('key'), 2);

	await setTimeout(100);
	assert.ok(store.has('key'));
	assert.equal(memoized('key'), 2);
	memoizeClear(memoized);
});

test('maxAge timers use peek when the cache provides it', async () => {
	class EvictingCache extends Map<string, CacheItem<string>> {
		override get(key: string) {
			const item = super.get(key);
			if (item && key === 'expiring') {
				this.delete('live');
			}

			return item;
		}

		peek(key: string) {
			return super.get(key);
		}
	}

	const cache = new EvictingCache();
	const readCount = trackCacheReads(cache);
	const memoized = memoize((key: string) => key, {cache, maxAge: key => key === 'live' ? 60_000 : 30});
	memoized('expiring');
	assert.equal(memoized('live'), 'live');
	assert.equal(memoized('live'), 'live');
	memoized('removed');
	cache.delete('removed');
	assert.equal(cache.size, 2);
	assert.equal(readCount(), 4);

	await setTimeout(100);
	assert.equal(cache.has('expiring'), false);
	assert.ok(cache.has('live'));
	assert.equal(readCount(), 4);
	memoizeClear(memoized);
});

test('a pending maxAge timer does not retain what the memoized function holds', async () => {
	// The eviction callback has to stay out of the closure that reaches the memoized function, or it pins whatever that function holds for the whole `maxAge`. That is what makes a decorated method retain its receiver, since the memoized function there is `target.bind(receiver)`. Only the `WeakRef` outlives `build`, so nothing else can keep the receiver alive.
	const build = () => {
		const receiver = {payload: 'x'.repeat(1_000_000)};
		// eslint-disable-next-line no-extra-bind -- `memoizeDecorator` memoizes a bound function.
		const memoized = memoize(((key: string) => `${key}${receiver.payload.length}`).bind(receiver), {maxAge: 60_000});
		const reference = new WeakRef(receiver);
		memoized('a');
		return reference;
	};

	const reference = build();

	await collectGarbage();

	assert.strictEqual(reference.deref(), undefined);
});

test('a retained cache adapter expires entries after the memoized function is collected', async () => {
	const {store, ...cache} = createSerializingCache();
	const build = () => {
		const memoized = memoize((key: string) => key.length, {cache, maxAge: 1000});
		memoized('a');
		return new WeakRef(memoized);
	};

	const reference = build();

	await collectGarbage();
	assert.strictEqual(reference.deref(), undefined);
	assert.equal(store.size, 1);

	await setTimeout(1500);
	assert.equal(store.size, 0);
	assert.equal(cache.get('a'), undefined);
});

test('a pending maxAge timer does not retain an evicted cache value', async () => {
	const cache = new Map<string, CacheItem<{payload: string}>>();
	let value: {payload: string} | undefined;
	const memoized = memoize((_key: string) => {
		value = {payload: 'x'.repeat(1_000_000)};
		return value;
	}, {cache, maxAge: 60_000});

	memoized('a');
	cache.delete('a');

	// With the entry gone from the cache, nothing but the pending timer can still reach the value, so the timer must not hold on to it for the whole `maxAge`.
	const reference = new WeakRef(value!);
	value = undefined;

	await collectGarbage();

	assert.strictEqual(reference.deref(), undefined);
});

test('an expiring entry is released from a cache that derives its own key', async () => {
	// `many-keys-map`, which the readme suggests for memoizing on all the arguments, stores a copy of the arguments array it is given, not the array itself. Nothing else holds that array after the call, so the timer has to, or it has nothing to delete by and the entry stays until something reads it.
	const backing = new Map<string, any>();
	const cache = {
		get(key: string[]) {
			return backing.get(JSON.stringify(key));
		},
		set(key: string[], value: any) {
			backing.set(JSON.stringify(key), value);
		},
		delete(key: string[]) {
			backing.delete(JSON.stringify(key));
		},
		clear() {
			backing.clear();
		},
	};

	const memoized = memoize((a: string, b: string) => `${a}${b}`, {cacheKey: arguments_ => arguments_, cache, maxAge: 1000});

	// Called from its own function, so the suspended frame of this async test cannot keep the arguments array alive.
	const call = () => {
		assert.equal(memoized('a', 'b'), 'ab');
	};

	call();
	assert.equal(backing.size, 1);

	// Collect the arguments array well before the timer is due, which a short `maxAge` cannot promise, since a timer here can fire hundreds of milliseconds late.
	await collectGarbage();

	await setTimeout(1500);
	assert.equal(backing.size, 0);
});

test('a `WeakMap` cache key is released once its entry expires', async () => {
	// The timer holds the key until it fires, so a `WeakMap` cache keeps a key alive for up to `maxAge`, and no longer.
	type Payload = {payload: string};

	const cache = new WeakMap<Payload>();
	let key: Payload | undefined = {payload: 'x'.repeat(1_000_000)};
	const memoized = memoize((cacheKey: Payload) => cacheKey, {cache, maxAge: 1000});

	const reference = new WeakRef(key);
	memoized(key);
	key = undefined;

	await setTimeout(1500);
	await collectGarbage();

	assert.strictEqual(reference.deref(), undefined);
});

for (const key of ['a', {}]) {
	test(`an expiring entry is released for ${typeof key} keys`, async () => {
		// An object key is deleted by identity, so the timer has to delete by the same object the entry was cached under.
		const cache = new Map();
		const memoized = memoize((cacheKey: typeof key) => cacheKey, {cache, maxAge: 100});

		assert.equal(memoized(key), key);
		assert.ok(cache.has(key));

		// The entry must be released when the timer fires.
		await setTimeout(300);
		assert.equal(cache.size, 0);
	});

	test(`a stale maxAge timer does not evict a newer entry for ${typeof key} keys`, async () => {
		// Models a cache that can evict an entry while its eviction timer is still pending, like the `quick-lru` documented in the readme.
		const cache = new Map<typeof key, CacheItem<number>>();
		let index = 0;
		let maxAge = 100;
		const memoized = memoize((_key: typeof key) => index++, {cache, maxAge: () => maxAge});

		assert.equal(memoized(key), 0);

		// Evict the entry, then immediately cache the same key again with a much longer `maxAge`.
		cache.delete(key);
		maxAge = 60_000;
		assert.equal(memoized(key), 1);

		// The first entry's timer fires here and must leave the replacement with the later expiry alone.
		await setTimeout(300);
		assert.equal(cache.get(key)?.data, 1);
		assert.equal(memoized(key), 1);
	});
}

test('an expiring entry is released for an `undefined` key', async () => {
	// Calling with no arguments gives an `undefined` key, which is a valid key like any other.
	const cache = new Map();
	const memoized = memoize(() => 'value', {cache, maxAge: 100});

	assert.equal(memoized(), 'value');
	assert.equal(cache.size, 1);

	await setTimeout(300);
	assert.equal(cache.size, 0);
});

test('an entry still expires when the wall clock jumps forward', async () => {
	const cache = new Map();
	let index = 0;
	const memoized = memoize((key: string) => index++, {cache, maxAge: 100});

	// Stepping the wall clock forward must not stop the entry from expiring, or a 100 ms entry would live for the length of the step.
	await withShiftedClock(3_600_000, () => {
		assert.equal(memoized('a'), 0);
	});

	await setTimeout(300);
	assert.equal(cache.size, 0);
	assert.equal(memoizeIsCached(memoized, 'a'), false);
	assert.equal(memoized('a'), 1);
});

test('an expiring entry costs one extra get when the cache has no peek', async () => {
	// The timer checks whether the cache evicted or replaced the entry. A cache that counts or reorders on get sees the extra read.
	const cache = new Map<string, CacheItem<string>>();
	const readCount = trackCacheReads(cache);
	const memoized = memoize((key: string) => key, {cache, maxAge: 100});
	memoized('a');
	assert.equal(readCount(), 1);

	// The second call hits the cache. The timer adds one more read when it fires.
	memoized('a');
	assert.equal(readCount(), 2);

	await setTimeout(200);
	assert.equal(cache.size, 0);
	assert.equal(readCount(), 3);
});

for (const operation of ['get', 'peek', 'delete'] as const) {
	test(`an expiry timer tolerates a cache ${operation} failure`, async () => {
		const {store, ...storage} = createSerializingCache();
		const method = operation === 'delete' ? storage.delete : storage.get;
		let isAvailable = true;
		let failures = 0;
		const cache = {
			...storage,
			[operation](key: string) {
				if (!isAvailable) {
					failures++;
					throw new Error('Cache unavailable');
				}

				return method(key);
			},
		};

		let calls = 0;
		const memoized = memoize((_key: string) => ++calls, {cache, maxAge: 100});
		assert.equal(memoized('key'), 1);
		isAvailable = false;

		await setTimeout(250);
		assert.equal(failures, 1);
		assert.ok(store.has('key'));

		if (operation !== 'peek') {
			assert.throws(() => memoized('key'), {message: 'Cache unavailable'});
		}

		isAvailable = true;
		assert.equal(memoized('key'), 2);
		memoizeClear(memoized);
	});
}

test('an expiring entry is released from a cache that does not preserve identity', async () => {
	// A cache that serializes hands back a fresh object on every read, so the timer can only go by the entry's expiry. It must still release the entry, or a persistent cache would grow without bound.
	const {store, ...cache} = createSerializingCache();

	let index = 0;
	const memoized = memoize((key: string) => index++, {cache, maxAge: 100});

	assert.equal(memoized('a'), 0);
	assert.equal(memoized('a'), 0);
	assert.equal(store.size, 1);

	await setTimeout(300);
	assert.equal(store.size, 0);
	assert.equal(memoized('a'), 1);
});

test('a stale timer leaves a newer entry alone in a cache without identity', async () => {
	const {store, ...cache} = createSerializingCache();

	let index = 0;
	let maxAge = 100;
	const memoized = memoize((key: string) => index++, {cache, maxAge: () => maxAge});

	assert.equal(memoized('a'), 0);

	// Drop the entry, then cache the same key again with a much longer `maxAge`.
	cache.delete('a');
	maxAge = 60_000;
	assert.equal(memoized('a'), 1);

	// The first entry's timer fires here and must not release the new entry.
	await setTimeout(300);
	assert.equal(store.size, 1);
	assert.equal(JSON.parse(store.get('a')!).data, 1);
	assert.equal(memoized('a'), 1);
});

test('cache option', () => {
	let index = 0;
	const fixture = (..._arguments: any) => index++;
	const memoized = memoize(fixture, {
		cache: new WeakMap(),
		cacheKey: <ReturnValue>([firstArgument]: [ReturnValue]): ReturnValue => firstArgument,
	});
	const foo = {};
	const bar = {};
	assert.equal(memoized(foo), 0);
	assert.equal(memoized(foo), 0);
	assert.equal(memoized(bar), 1);
	assert.equal(memoized(bar), 1);
});

test('a preseeded cache item is removed on an expired read', async () => {
	// `CacheItem#maxAge` is an absolute timestamp, not a duration, so a seeded entry has to be stamped with one.
	const cache = new Map<string, CacheItem<string>>([
		['seeded', {data: 'seeded value', maxAge: Date.now() + 100}],
	]);

	const memoized = memoize((key: string) => `live ${key}`, {cache, maxAge: 100});

	assert.equal(memoized('seeded'), 'seeded value');
	assert.ok(memoizeIsCached(memoized, 'seeded'));
	assert.equal(memoized('computed'), 'live computed');

	await setTimeout(250);
	assert.equal(cache.has('computed'), false);
	assert.ok(cache.has('seeded'));
	assert.equal(memoizeIsCached(memoized, 'seeded'), false);
	assert.equal(cache.has('seeded'), false);
});

test('a cache item `maxAge` is a timestamp, not a duration', () => {
	// The same value read as the `maxAge` option's duration, which makes it a timestamp in 1970, so the entry counts as already expired.
	const cache = new Map<string, CacheItem<string>>([
		['seeded', {data: 'seeded value', maxAge: 60_000}],
	]);

	const memoized = memoize((key: string) => `live ${key}`, {cache});

	assert.equal(memoized('seeded'), 'live seeded');
	assert.ok(cache.get('seeded').maxAge > Date.now());
});

test('promise support', async () => {
	let index = 0;
	const memoized = memoize(async (a?: unknown) => index++);
	assert.equal(await memoized(), 0);
	assert.equal(await memoized(), 0);
	assert.equal(await memoized(10), 1);
});

test('preserves the original function name', () => {
	assert.equal(memoize(function foo() {}).name, 'foo'); // eslint-disable-line func-names, @typescript-eslint/no-empty-function
});

test('.clear()', () => {
	let index = 0;
	const fixture = () => index++;
	const memoized = memoize(fixture);
	assert.equal(memoized(), 0);
	assert.equal(memoized(), 0);
	memoizeClear(memoized);
	assert.equal(memoized(), 1);
	assert.equal(memoized(), 1);
});

test('prototype support', () => {
	class Unicorn {
		index = 0;
		foo() {
			return this.index++;
		}
	}

	Unicorn.prototype.foo = memoize(Unicorn.prototype.foo);

	const unicorn = new Unicorn();

	assert.equal(unicorn.foo(), 0);
	assert.equal(unicorn.foo(), 0);
	assert.equal(unicorn.foo(), 0);
});

test('`this` is forwarded when the cache misses', () => {
	// Only the first argument is the cache key, so use a distinct key per receiver to make sure each of these takes the cache-miss path.
	const memoized = memoize(function (this: {value: number}, increment: number) {
		return this.value + increment;
	});

	const first = {value: 1};
	const second = {value: 100};

	assert.equal(memoized.call(first, 1), 2);
	assert.equal(memoized.call(first, 1), 2);
	assert.equal(memoized.call(second, 2), 102);
	assert.equal(memoized.call(second, 2), 102);
});

test('all arguments are forwarded unchanged', () => {
	const reference = {};
	let seen: readonly unknown[] = [];
	const memoized = memoize((...arguments_: unknown[]) => {
		seen = arguments_;
		return arguments_.length;
	});

	assert.equal(memoized(), 0);
	assert.deepEqual(seen, []);

	assert.equal(memoized(1, reference, undefined, null), 4);
	assert.equal(seen.length, 4);
	assert.equal(seen[0], 1);
	assert.equal(seen[1], reference);
	assert.equal(seen[2], undefined);
	assert.equal(seen[3], null);
});

test('a memoized function can call itself', () => {
	let calls = 0;
	const memoized = memoize((value: number): number => {
		calls++;
		return value === 0 ? 0 : memoized(value - 1);
	});

	assert.equal(memoized(3), 0);
	assert.equal(calls, 4);

	// Every key along the way is cached, so nothing recomputes.
	assert.equal(memoized(3), 0);
	assert.equal(calls, 4);
});

test('memoizeClear() throws when called with a plain function', () => {
	assert.throws(() => {
		memoizeClear(() => {}); // eslint-disable-line @typescript-eslint/no-empty-function
	}, {
		message: 'Can\'t clear a function that was not memoized!',
		name: 'TypeError',
	});
});

test('memoizeClear() throws when called on an unclearable cache', () => {
	const fixture = () => 1;
	const memoized = memoize(fixture, {
		cache: new WeakMap(),
	});

	assert.throws(() => {
		memoizeClear(memoized);
	}, {
		message: 'The cache Map can\'t be cleared!',
		name: 'TypeError',
	});
});

test('maxAge - cache item expires after specified duration', async () => {
	let index = 0;
	const fixture = () => index++;
	const memoized = memoize(fixture, {maxAge: 100});

	assert.equal(memoized(), 0); // Initial call, cached
	assert.equal(memoized(), 0); // Subsequent call, still cached
	await setTimeout(150); // Wait for longer than maxAge
	assert.equal(memoized(), 1); // Cache expired, should compute again
});

test('an expired item is deleted from the cache when it is read', async () => {
	// The eviction timer removes the entry on its own, so checking the size after a recompute cannot tell the lazy delete apart from the write that replaced it. Count the deletes instead, with a `maxAge` long enough that no timer is due.
	let index = 0;
	const fixture = () => index++;
	const cache = new Map();
	const deleted: unknown[] = [];
	const delete_ = cache.delete.bind(cache);
	cache.delete = key => {
		deleted.push(key);
		return delete_(key);
	};

	const memoized = memoize(fixture, {maxAge: 60_000, cache});

	assert.equal(memoized('a'), 0);
	assert.equal(deleted.length, 0, 'a live entry is not deleted');

	// Step the clock past the expiry so the entry is expired without its 60 second timer being anywhere near due, then read it.
	await withShiftedClock(3_600_000, () => {
		assert.equal(memoized('a'), 1);
	});

	assert.deepEqual(deleted, ['a'], 'the stale entry was deleted, not just overwritten');
	assert.equal(cache.size, 1);
});

test('maxAge - complex arguments and cache expiration', async () => {
	let index = 0;
	const fixture = object => index++;
	const memoized = memoize(fixture, {maxAge: 100, cacheKey: JSON.stringify});

	const argument = {key: 'value'};
	assert.equal(memoized(argument), 0);
	await setTimeout(150);
	assert.equal(memoized(argument), 1); // Argument is the same, but should recompute due to expiration
});

test('maxAge - different arguments have separate expirations', async () => {
	let index = 0;
	const fixture = x => index++;
	const memoized = memoize(fixture, {maxAge: 100});

	assert.equal(memoized('a'), 0);
	await setTimeout(150); // Expire the cache for 'a'
	assert.equal(memoized('b'), 1); // 'b' should be a separate cache entry
	assert.equal(memoized('a'), 2); // 'a' should be recomputed
});

test('memoizeIsCached() checks if arguments are cached', () => {
	let index = 0;
	const fixture = (a?: unknown) => index++;
	const memoized = memoize(fixture);

	assert.equal(memoizeIsCached(memoized, 1), false);
	memoized(1);
	assert.ok(memoizeIsCached(memoized, 1));
	assert.equal(memoizeIsCached(memoized, 2), false);
	memoized(2);
	assert.ok(memoizeIsCached(memoized, 2));
	assert.ok(memoizeIsCached(memoized, 1));
});

test('memoizeIsCached() works with custom cacheKey', () => {
	let index = 0;
	const fixture = (a?: unknown, b?: unknown) => index++;
	const memoized = memoize(fixture, {cacheKey: JSON.stringify});

	assert.equal(memoizeIsCached(memoized, 1, 2), false);
	memoized(1, 2);
	assert.ok(memoizeIsCached(memoized, 1, 2));
	assert.equal(memoizeIsCached(memoized, 1, 3), false);
	assert.equal(memoizeIsCached(memoized, 2, 1), false);
});

test('memoizeIsCached() with maxAge', async () => {
	let index = 0;
	const fixture = (a?: unknown) => index++;
	const memoized = memoize(fixture, {maxAge: 100});

	assert.equal(memoizeIsCached(memoized, 1), false);
	memoized(1);
	assert.ok(memoizeIsCached(memoized, 1));
	await setTimeout(150);
	assert.equal(memoizeIsCached(memoized, 1), false);
});

test('memoizeIsCached() returns false for non-memoized functions', () => {
	const fixture = (a?: unknown) => a;
	assert.equal(memoizeIsCached(fixture, 1), false);
});

test('memoizeIsCached() handles same function memoized with different options', () => {
	let index = 0;
	const fixture = (a?: unknown, b?: unknown) => index++;

	// Memoize the same function twice with different cache keys
	const memoized1 = memoize(fixture);
	const memoized2 = memoize(fixture, {cacheKey: JSON.stringify});

	memoized1(1, 2);
	memoized2(1, 2);

	// Default cacheKey only considers first argument
	assert.ok(memoizeIsCached(memoized1, 1, 2));
	assert.ok(memoizeIsCached(memoized1, 1, 3)); // Still cached (same first argument)

	// JSON.stringify considers all arguments
	assert.ok(memoizeIsCached(memoized2, 1, 2));
	assert.equal(memoizeIsCached(memoized2, 1, 3), false); // Not cached (different arguments)
});

for (const maxAge of [0, -1]) {
	test(`a \`maxAge\` of ${maxAge} returns a memoized function that never caches`, () => {
		let index = 0;
		const cache = new Map<number, CacheItem<number>>();
		const fixture = (a?: unknown) => index++;
		const memoized = memoize(fixture, {maxAge, cache});

		assert.notStrictEqual(memoized, fixture);

		assert.equal(memoized(1), 0);
		assert.equal(memoized(1), 1);
		assert.equal(cache.size, 0);
		assert.equal(memoizeIsCached(memoized, 1), false);
		memoizeClear(memoized);
	});
}

test('memoizeClear() on a never-caching wrapper leaves the wrapped function alone', () => {
	let index = 0;
	const inner = memoize((a?: unknown) => index++);
	const outer = memoize(inner, {maxAge: 0});

	inner('x');
	assert.ok(memoizeIsCached(inner, 'x'));

	outer('x');
	memoizeClear(outer);

	// The outer wrapper never cached anything, so clearing it must not reach the memoized function it wraps.
	assert.ok(memoizeIsCached(inner, 'x'));
});

test('maxAge - immediate expiration', async () => {
	let index = 0;
	const fixture = () => index++;
	const memoized = memoize(fixture, {maxAge: 1});
	assert.equal(memoized(), 0);
	await setTimeout(10);
	assert.equal(memoized(), 1); // Cache should expire immediately
});

test('maxAge - high concurrency', async () => {
	let index = 0;
	const fixture = () => index++;
	// The loop below takes 1 to 35 ms here, and more under load, so the `maxAge` has to be well clear of that. At 50 ms the entry could expire part way through the loop, which recomputes a second time and makes the assertion below see 2.
	const memoized = memoize(fixture, {maxAge: 1000});

	// Simulate concurrent calls
	for (let job = 0; job < 10_000; job++) {
		memoized();
	}

	await setTimeout(1100);
	assert.equal(memoized(), 1);
});

test('maxAge dependent on function parameters', async () => {
	let index = 0;
	const fixture = (x: number) => index++;
	const memoized = memoize(fixture, {
		maxAge: x => x * 500,
	});

	assert.equal(memoized(1), 0); // Initial call, cached
	await setTimeout(100);
	assert.equal(memoized(1), 0); // Still cached
	await setTimeout(500);
	assert.equal(memoized(1), 1); // Cache expired, should compute again

	assert.equal(memoized(2), 2); // Initial call with different parameter, cached
	await setTimeout(1100);
	assert.equal(memoized(2), 3); // Cache expired, should compute again
});

test('memoizeClear() cancels the pending timers of a shared cache', async () => {
	// Memoized functions that share a cache also share its timers, so clearing one clears the entries and timers of both.
	const cache = new Map<string, CacheItem<string>>();
	const readCount = trackCacheReads(cache);
	const first = memoize((key: string) => `first ${key}`, {cache, maxAge: 100});
	const second = memoize((key: string) => `second ${key}`, {cache, maxAge: 100});

	assert.equal(first('a'), 'first a');
	assert.equal(second('b'), 'second b');

	memoizeClear(first);
	assert.equal(cache.size, 0);

	// A timer reads the cache when it fires, so no more reads means that both were cancelled.
	const readsAfterClear = readCount();
	await setTimeout(250);
	assert.equal(readCount(), readsAfterClear);
});

test('allows Infinity as a maxAge number', () => {
	let index = 0;
	const fixture = (value?: unknown) => index++;
	const memoized = memoize(fixture, {maxAge: Infinity});
	assert.equal(memoized('z'), 0);
	assert.ok(memoizeIsCached(memoized, 'z'));
});

test('an entry with an infinite maxAge survives any clock reading', async () => {
	const cache = new Map();
	const memoized = memoize((a?: string) => `${a}!`, {cache});

	assert.equal(memoized('a'), 'a!');
	assert.equal(cache.get('a').maxAge, Infinity);

	// The cache-hit path skips the clock read entirely for an infinite `maxAge`. Check that stays correct no matter how far the clock moves.
	await withShiftedClock(1_000_000_000, () => {
		assert.ok(memoizeIsCached(memoized, 'a'));
		assert.equal(memoized('a'), 'a!');
	});

	assert.equal(cache.size, 1);
});

// `undefined` is the only non-number result that uses the default. Other non-number results throw.
for (const maxAge of [Infinity, undefined]) {
	test(`maxAge function returning ${maxAge} caches indefinitely`, () => {
		let index = 0;
		const memoized = memoize((value?: unknown) => index++, {maxAge: () => maxAge});
		assert.equal(memoized('a'), 0);
		assert.equal(memoized('a'), 0);
		assert.ok(memoizeIsCached(memoized, 'a'));
	});
}

for (const maxAge of [0, -100]) {
	test(`maxAge function returning ${maxAge} disables caching`, () => {
		let index = 0;
		const memoized = memoize((value?: unknown) => index++, {maxAge: () => maxAge});
		assert.equal(memoized('a'), 0);
		assert.equal(memoized('a'), 1);
		assert.equal(memoizeIsCached(memoized, 'a'), false);
	});
}

test('maxAge function validation - throws on a non-number result', () => {
	// `undefined` is the one non-number that is accepted, since a `maxAge` function that returns nothing is treated as `Infinity`. Every other unusable value has to be reported, which it only is if the check is for `undefined` alone.
	const invalidMaxAges = [NaN, null, '100', true, {}, []] as unknown[];

	for (const invalidMaxAge of invalidMaxAges) {
		const memoized = memoize(() => 42, {
			maxAge() {
				return invalidMaxAge as number;
			},
		});

		assert.throws(() => memoized(), {
			name: 'TypeError',
			message: 'The `maxAge` function must return a finite number, `0`, or `Infinity`.',
		});
	}
});

test('maxAge function validation - throws on excessive timeout', () => {
	const fixture = () => 42;
	const memoized = memoize(fixture, {
		maxAge() {
			return 2_147_483_648; // One more than max
		},
	});
	assert.throws(() => memoized(), {
		name: 'TypeError',
		message: 'The `maxAge` function result cannot exceed 2147483647.',
	});
});

test('maxAge option validation - throws on excessive timeout at memoize time', () => {
	// The option has its own message for this, reported at `memoize()` time rather than on the first call.
	assert.throws(() => memoize(() => 42, {maxAge: 2_147_483_648}), {
		name: 'TypeError',
		message: 'The `maxAge` option cannot exceed 2147483647.',
	});
});

test('maxAge option validation - throws on invalid values at memoize time', () => {
	// The option is only ever used as a number, so an unusable value is a programming error and must not wait for the first call to surface. `'100'` is here because a non-function `maxAge` used to fail on the first call with the `maxAge` function error message, which pointed at the wrong source.
	// Negative finite values disable caching. Negative infinity throws, as documented in the readme.
	const invalidMaxAges = [NaN, -Infinity, null, '100', true, {}, []] as unknown as number[];

	for (const maxAge of invalidMaxAges) {
		assert.throws(() => memoize(() => 42, {maxAge}), {
			name: 'TypeError',
			message: 'The `maxAge` option must be a finite number, `0`, or `Infinity`.',
		});
	}
});
