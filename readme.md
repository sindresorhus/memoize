# memoize

> [Memoize](https://en.wikipedia.org/wiki/Memoization) functions - An optimization used to speed up consecutive function calls by caching the result of calls with identical input

Memoize schedules automatic cleanup for entries it writes with an expiry. Use `memoizeClear()` to clear the cache.

<!-- Please keep this section in sync with https://github.com/sindresorhus/p-memoize/blob/main/readme.md -->

By default, **only the memoized function's first argument is considered**, using the same equality as `Map` keys. If you need to cache multiple arguments or cache objects by value, see [caching strategies](#caching-strategy).

If you want to memoize Promise-returning functions (like `async` functions), you might be better served by [p-memoize](https://github.com/sindresorhus/p-memoize).

## Install

```sh
npm install memoize
```

## Usage

```js
import memoize from 'memoize';

let index = 0;
const counter = () => ++index;
const memoized = memoize(counter);

memoized('foo');
//=> 1

// Cached as it's the same argument
memoized('foo');
//=> 1

// Not cached anymore as the argument changed
memoized('bar');
//=> 2

memoized('bar');
//=> 2

// Only the first argument is considered by default
memoized('bar', 'foo');
//=> 2
```

##### Works well with Promise-returning functions

For more Promise-specific behaviors, use [p-memoize](https://github.com/sindresorhus/p-memoize).

```js
import memoize from 'memoize';

let index = 0;
const counter = async () => ++index;
const memoized = memoize(counter);

console.log(await memoized());
//=> 1

// The return value didn't increase as it's cached
console.log(await memoized());
//=> 1
```

```js
import memoize from 'memoize';
import got from 'got';
import delay from 'delay';

const memoizedGot = memoize(got, {maxAge: 1000});

await memoizedGot('https://sindresorhus.com');

// This call is cached
await memoizedGot('https://sindresorhus.com');

await delay(2000);

// This call is not cached as the cache has expired
await memoizedGot('https://sindresorhus.com');
```

### Caching strategy

By default, only the first argument determines the cache key. `Map` keys use [`SameValueZero`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Equality_comparisons_and_sameness#same-value-zero_equality) equality. `NaN` matches itself, and objects and functions match by identity.

```js
import memoize from 'memoize';

const pow = memoize((a, b) => Math.pow(a, b));

pow(2, 2); // => 4, stored in cache with the key 2 (number)
pow(2, 3); // => 4, retrieved from cache at key 2 (number), it's wrong
```

Use the `cache` and `cacheKey` options appropriate to your function. In this case, the following could work:

```js
import memoize from 'memoize';

const pow = memoize((a, b) => Math.pow(a, b), {
	cacheKey: arguments_ => arguments_.join(',')
});

pow(2, 2); // => 4, stored in cache with the key '2,2' (both arguments as one string)
pow(2, 3); // => 8, stored in cache with the key '2,3'
```

More advanced examples follow.

#### Example: Options-like argument

Objects match by identity. Each call below creates a new object, so each gets its own cache entry:

```js
import memoize from 'memoize';

const heavyMemoizedOperation = memoize(heavyOperation);

heavyMemoizedOperation({full: true}); // Stored in cache with the object as key
heavyMemoizedOperation({full: true}); // Stored in cache with the object as key, again
// The objects appear the same, but in JavaScript, they're different objects
```

Serialize or hash them with `JSON.stringify` or something like [serialize-javascript](https://github.com/yahoo/serialize-javascript), which can also serialize `RegExp`, `Date`, and so on.

```js
import memoize from 'memoize';

const heavyMemoizedOperation = memoize(heavyOperation, {cacheKey: JSON.stringify});

heavyMemoizedOperation({full: true}); // Stored in cache with the key '[{"full":true}]' (string)
heavyMemoizedOperation({full: true}); // Retrieved from cache
```

The same solution also works if it accepts multiple serializable objects:

```js
import memoize from 'memoize';

const heavyMemoizedOperation = memoize(heavyOperation, {cacheKey: JSON.stringify});

heavyMemoizedOperation('hello', {full: true}); // Stored in cache with the key '["hello",{"full":true}]' (string)
heavyMemoizedOperation('hello', {full: true}); // Retrieved from cache
```

#### Example: Multiple non-serializable arguments

If your function accepts multiple arguments that `JSON.stringify` does not support (e.g. DOM elements and functions), extend the default key comparison to all arguments with [`many-keys-map`](https://github.com/fregante/many-keys-map):

```js
import memoize from 'memoize';
import ManyKeysMap from 'many-keys-map';

const addListener = (emitter, eventName, listener) => emitter.on(eventName, listener);

const addOneListener = memoize(addListener, {
	cacheKey: arguments_ => arguments_, // Use *all* the arguments as key
	cache: new ManyKeysMap() // Correctly handles all the arguments for exact equality
});

addOneListener(header, 'click', console.log); // `addListener` is run, and it's cached with the `arguments` array as key
addOneListener(header, 'click', console.log); // `addListener` is not run again because the arguments are the same
addOneListener(mainContent, 'load', console.log); // `addListener` is run, and it's cached with the `arguments` array as key
```

Better yet, if your function’s arguments are compatible with `WeakMap`, use [`deep-weak-map`](https://github.com/futpib/deep-weak-map) instead, which helps avoid memory leaks.

## API

### memoize(fn, options?)

#### fn

Type: `Function`

The function to be memoized.

#### options

Type: `object`

##### maxAge

Type: `number` | `Function`\
Default: `Infinity`\
Example: `date => date < new Date() ? Infinity : 60_000`

Milliseconds until the cache entry expires. A function receives the same arguments as the memoized function and returns the duration.

- `0` or a negative finite value: Do not cache the result
- `Infinity`: Cache indefinitely (no expiration)
- Positive finite number: Cache for the specified milliseconds

A function that returns `undefined` uses the default of `Infinity`. Invalid values such as `NaN`, `-Infinity`, or durations above the `setTimeout` limit of `2147483647` throw.

##### cacheKey

Type: `Function`\
Default: `arguments_ => arguments_[0]`\
Example: `arguments_ => JSON.stringify(arguments_)`

Determines the cache key from the function arguments. By default, **only the first argument is considered**, using the same equality as `Map` keys. `NaN` matches itself, and objects and functions match by identity.

A `cacheKey` function can return any type supported by `Map` (or whatever structure you use in the `cache` option).

See [caching strategies](#caching-strategy).

##### cache

Type: `object`\
Default: `new Map()`

Custom storage with synchronous methods. Provide `.get(key)`, `.set(key, value)`, and `.delete(key)`. `.clear()` and `.peek(key)` are optional. Examples include `WeakMap` and [`quick-lru`](https://github.com/sindresorhus/quick-lru).

Store and return `{data, maxAge}` unchanged. The entry’s `maxAge` is an absolute `Date.now()` timestamp or `Infinity`. Preserve `Infinity` when using JSON, which encodes it as `null` (expired).

Entries that `memoize()` writes with a finite `maxAge` are deleted by a timer, which reads the entry first to make sure it was not replaced. The timer uses `.peek(key)` when available, so that the read does not change recency or statistics, and otherwise `.get(key)`. It ignores exceptions from the cache. Other expired entries, such as preseeded ones, are deleted when they are read.

A pending timer keeps the cache and the key in memory until it fires or `memoizeClear()` cancels it, even with a `WeakMap`. Timers do not survive a restart, so for persistent storage, also use the storage’s own expiry mechanism.

### memoizeDecorator(options)

Returns a [decorator](https://github.com/tc39/proposal-decorators) to memoize class methods, static class methods, or getters.

Notes:

- Uses [TC39 stage 3 decorators](https://github.com/tc39/proposal-decorators), supported natively in TypeScript 5.0+ and modern JavaScript engines;
- Supports methods with public names and both public and `#private` getters.
- Each receiver is memoized separately and gets its own `Map`, so the `cache` option is not supported. A single cache would be shared by every receiver, letting one instance be served another instance's result.

#### options

Type: `object`

Same as options for `memoize()`, except `cache`, which is not supported.

```ts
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

### memoizeClear(fn)

Clear all cached data of a memoized function.

#### fn

Type: `Function`

The memoized function.

### memoizeIsCached(fn, ...arguments)

Check if a specific set of arguments is cached for a memoized function.

Returns `true` if the arguments are cached and not expired, `false` otherwise.

Uses the same argument processing as the memoized function, including any custom `cacheKey` function.

```js
import memoize, {memoizeIsCached} from 'memoize';

const expensive = memoize((a, b) => a + b, {cacheKey: JSON.stringify});
expensive(1, 2);

memoizeIsCached(expensive, 1, 2);
//=> true

memoizeIsCached(expensive, 3, 4);
//=> false
```

#### fn

Type: `Function`

The memoized function.

#### arguments

The arguments to check.

## Tips

### Cache statistics

To count cache hits and misses, use [stats-map](https://github.com/SamVerschueren/stats-map) as the cache.

#### Example

```js
import memoize from 'memoize';
import StatsMap from 'stats-map';
import got from 'got';

const cache = new StatsMap();
const memoizedGot = memoize(got, {cache});

await memoizedGot('https://sindresorhus.com');
await memoizedGot('https://sindresorhus.com');
await memoizedGot('https://sindresorhus.com');

console.log(cache.stats);
//=> {hits: 2, misses: 1}
```

## Related

- [p-memoize](https://github.com/sindresorhus/p-memoize) - Memoize promise-returning & async functions
