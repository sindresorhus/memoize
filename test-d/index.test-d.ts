/* eslint-disable unicorn/consistent-boolean-name -- This file declares boolean-returning functions with neutral names on purpose, so the memoized types can be checked. */
import {expectTypeOf, expectError} from 'nz';
import memoize, {memoizeClear, memoizeDecorator, memoizeIsCached} from '../index.js';

// eslint-disable-next-line unicorn/prefer-native-coercion-functions -- Required `string` type
const function_ = (text: string) => Boolean(text);

const memoized = memoize(function_);
expectTypeOf(memoized).toBe<typeof function_>();
expectTypeOf(memoizeIsCached(memoized, 'test')).toBe<boolean>();

expectTypeOf(memoize(function_, {maxAge: 1})).toBe<typeof function_>();
expectTypeOf(memoize(function_, {maxAge: text => text.length > 0 ? 1000 : undefined})).toBe<typeof function_>();
expectTypeOf(memoize(function_, {cacheKey: ([firstArgument]: [string]) => firstArgument})).toBe<typeof function_>();
expectTypeOf(memoize(function_, {
	// The cacheKey returns an array. This isn't deduplicated by a regular Map, but it's valid. The correct solution would be to use ManyKeysMap to deduplicate it correctly
	cacheKey: (arguments_: [string]) => arguments_,
	cache: new Map<[string], {data: boolean; maxAge: number}>(),
})).toBe<typeof function_>();
// The `firstArgument` of `fn` is of type `string`, so it's used
expectTypeOf(memoize(function_, {cache: new Map<string, {data: boolean; maxAge: number}>()})).toBe<typeof function_>();

/**
Overloaded function tests.
*/
function overloadedFunction(parameter: false): false;
function overloadedFunction(parameter: true): true;
function overloadedFunction(parameter: boolean): boolean {
	return parameter;
}

const memoizedOverloaded = memoize(overloadedFunction);
// For overloaded functions, the isMemoized method uses the last overload signature
expectTypeOf(memoizedOverloaded(true)).toBe<true>();
expectTypeOf(memoizedOverloaded(false)).toBe<false>();
expectTypeOf(memoizeIsCached(memoizedOverloaded, true)).toBe<boolean>();

memoizeClear(function_);

// `cacheKey` tests.
// The argument should match the memoized function’s parameters
// eslint-disable-next-line unicorn/prefer-native-coercion-functions -- Required `string` type
memoize((text: string) => Boolean(text), {
	cacheKey(arguments_) {
		expectTypeOf(arguments_).toBe<[string]>();
	},
});

memoize(() => 1, {
	cacheKey(arguments_) {
		expectTypeOf(arguments_).toBe<[]>(); // eslint-disable-line @typescript-eslint/no-restricted-types
	},
});

// Ensures that the various cache functions infer their arguments type from the return type of `cacheKey`
memoize((_arguments: {key: string}) => 1, {
	cacheKey(arguments_: [{key: string}]) {
		expectTypeOf(arguments_).toBe<[{key: string}]>();
		return new Date();
	},
	cache: {
		get(key) {
			expectTypeOf(key).toBe<Date>();

			return {
				data: 5,
				maxAge: 2,
			};
		},
		peek(key) {
			expectTypeOf(key).toBe<Date>();
			return undefined;
		},
		set(key, data) {
			expectTypeOf(key).toBe<Date>();
			expectTypeOf(data).toBe<{data: number; maxAge: number}>();
		},
		delete(key) {
			expectTypeOf(key).toBe<Date>();
		},
		clear: () => undefined,
	},
});

class DecoratedClass {
	@memoizeDecorator()
	static staticMethod(text: string) {
		return text;
	}

	value = 'value';

	@memoizeDecorator()
	get #privateGetter() {
		return this.value;
	}

	@memoizeDecorator()
	method(text: string) {
		return text;
	}

	@memoizeDecorator()
	get getter() {
		return this.#privateGetter;
	}
}

const decorated = new DecoratedClass();
expectTypeOf(decorated.method('test')).toBe<string>();
expectTypeOf(DecoratedClass.staticMethod('test')).toBe<string>();
expectTypeOf(decorated.getter).toBe<string>();

// A decorated member is memoized per receiver, so it cannot take a shared cache.
expectError(memoizeDecorator({cache: new Map()}));
expectError(memoizeDecorator({maxAge: 1000, cache: new Map()}));
const decoratorOptionsWithCache = {maxAge: 1000, cache: new Map()};
expectError(memoizeDecorator(decoratorOptionsWithCache));
