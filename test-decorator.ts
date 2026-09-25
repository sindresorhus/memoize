/* eslint-disable node-test/no-duplicate-assertions -- Calling a memoized function twice and asserting the same result is the behaviour under test, not a repeated assertion. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {setTimeout} from 'node:timers/promises';
import {memoizeClear, memoizeDecorator, memoizeIsCached} from './index.js';

test('memoizeDecorator()', () => {
	let returnValue = 1;
	const returnValue2 = 101;

	class TestClass {
		@memoizeDecorator()
		counter() {
			return returnValue++;
		}

		@memoizeDecorator()
		counter2() {
			return returnValue2;
		}
	}

	const alpha = new TestClass();
	assert.equal(alpha.counter(), 1);
	assert.equal(alpha.counter(), 1, 'The method should be memoized');
	assert.equal(alpha.counter2(), 101, 'The method should be memoized separately from the other one');

	const beta = new TestClass();
	assert.equal(beta.counter(), 2, 'The method should not be memoized across instances');
});

test('memoizeDecorator() does not call getters during decoration', () => {
	class TestClass {
		isInitialized = true;

		@memoizeDecorator()
		get value() {
			if (!this.isInitialized) {
				throw new Error('constructor has not been called');
			}

			return Math.random();
		}
	}

	const instance = new TestClass();
	const {value} = instance;
	assert.equal(instance.value, value);
});

test('memoizeDecorator() applies options to getters', async () => {
	class TestClass {
		value = 0;

		@memoizeDecorator({maxAge: 50})
		get nextValue() {
			this.value++;
			return this.value;
		}
	}

	const instance = new TestClass();
	assert.equal(instance.nextValue, 1);
	assert.equal(instance.nextValue, 1);
	await setTimeout(70);
	assert.equal(instance.nextValue, 2);
});

test('memoizeDecorator() memoizes getters per instance', () => {
	class TestClass {
		value = 0;

		@memoizeDecorator()
		get nextValue() {
			this.value++;
			return this.value;
		}
	}

	const firstInstance = new TestClass();
	const secondInstance = new TestClass();

	assert.equal(firstInstance.nextValue, 1);
	assert.equal(firstInstance.nextValue, 1);
	assert.equal(secondInstance.nextValue, 1);
	assert.equal(secondInstance.nextValue, 1);
});

test('memoizeDecorator() works with static methods', () => {
	let value = 0;

	class BaseClass {
		@memoizeDecorator()
		static nextValue(key: string) {
			value++;
			return `${this.name}-${key}-${value}`;
		}

		value = 0;
	}

	class ChildClass extends BaseClass {}

	assert.equal(Object.hasOwn(ChildClass, 'nextValue'), false);

	assert.equal(BaseClass.nextValue('a'), 'BaseClass-a-1');
	assert.equal(BaseClass.nextValue('a'), 'BaseClass-a-1');
	assert.ok(memoizeIsCached(BaseClass.nextValue, 'a'));

	assert.equal(ChildClass.nextValue('a'), 'ChildClass-a-2');
	assert.equal(ChildClass.nextValue('a'), 'ChildClass-a-2');
	assert.ok(memoizeIsCached(ChildClass.nextValue, 'a'));
	assert.ok(Object.hasOwn(ChildClass, 'nextValue'));
	assert.equal(Object.prototype.propertyIsEnumerable.call(ChildClass, 'nextValue'), false);

	assert.notStrictEqual(BaseClass.nextValue, ChildClass.nextValue);
	memoizeClear(BaseClass.nextValue);
	assert.equal(memoizeIsCached(BaseClass.nextValue, 'a'), false);
	assert.ok(memoizeIsCached(ChildClass.nextValue, 'a'));
	assert.equal(BaseClass.nextValue('a'), 'BaseClass-a-3');
	assert.equal(ChildClass.nextValue('a'), 'ChildClass-a-2');
});

test('memoizeDecorator() composes with an outer decorator on a static method', () => {
	let calls = 0;
	let outerCalls = 0;
	function prefix<Receiver>(target: (this: Receiver, key: string) => string) {
		return function (this: Receiver, key: string) {
			outerCalls++;
			return `outer:${target.call(this, key)}`;
		};
	}

	class BaseClass {
		@prefix
		@memoizeDecorator()
		static nextValue(key: string) {
			return `${this.name}-${key}-${++calls}`;
		}

		value = 0;
	}

	class ChildClass extends BaseClass {}

	assert.equal(BaseClass.nextValue('a'), 'outer:BaseClass-a-1');
	assert.equal(BaseClass.nextValue('a'), 'outer:BaseClass-a-1');
	assert.equal(ChildClass.nextValue('a'), 'outer:ChildClass-a-2');
	assert.equal(ChildClass.nextValue('a'), 'outer:ChildClass-a-2');
	assert.equal(outerCalls, 4);
});

test('memoizeDecorator() binds an inherited static method on a replacement class', () => {
	const replaceWithSubclass = <ClassType extends new (...arguments_: any[]) => {value: number}>(target: ClassType) => class extends target {};
	let calls = 0;

	@replaceWithSubclass
	class TestClass {
		@memoizeDecorator()
		static getReceiver() {
			calls++;
			return this;
		}

		value = 0;
	}

	const {getReceiver} = TestClass;
	assert.equal(getReceiver(), TestClass);
	assert.equal(getReceiver(), TestClass);
	assert.equal(calls, 1);
	assert.ok(memoizeIsCached(getReceiver));
});

test('memoizeDecorator() preserves late binding for deep static inheritance', () => {
	let value = 0;

	class BaseClass {
		@memoizeDecorator()
		static nextValue(key: string) {
			value++;
			return `${this.name}-${key}-${value}`;
		}

		value = 0;
	}

	class ChildClass extends BaseClass {}

	class GrandChildClass extends ChildClass {}

	assert.equal(ChildClass.nextValue('a'), 'ChildClass-a-1');
	assert.equal(ChildClass.nextValue('a'), 'ChildClass-a-1');
	assert.equal(GrandChildClass.nextValue('a'), 'GrandChildClass-a-2');
	assert.equal(GrandChildClass.nextValue('a'), 'GrandChildClass-a-2');
	assert.ok(memoizeIsCached(ChildClass.nextValue, 'a'));
	assert.ok(memoizeIsCached(GrandChildClass.nextValue, 'a'));
});

test('memoizeDecorator() preserves static overrides that call super', () => {
	class BaseClass {
		static count = 0;
		@memoizeDecorator()
		static nextValue() {
			this.count ??= 0;
			this.count++;
			return `${this.name}-${this.count}`;
		}

		value = 0;
	}

	class ChildClass extends BaseClass {
		static count = 0;

		static override nextValue() {
			return `child:${super.nextValue()}`;
		}
	}

	class GrandChildClass extends ChildClass {
		static count = 0;
	}

	assert.equal(ChildClass.nextValue(), 'child:ChildClass-1');
	assert.equal(ChildClass.nextValue(), 'child:ChildClass-1');
	assert.equal(GrandChildClass.nextValue(), 'child:GrandChildClass-1');
	assert.equal(GrandChildClass.nextValue(), 'child:GrandChildClass-1');
	assert.equal(ChildClass.count, 1);
	assert.equal(GrandChildClass.count, 1);
});

test('memoizeDecorator() installs instance methods as non-enumerable own properties', () => {
	let value = 0;

	class TestClass {
		value = 1;

		@memoizeDecorator()
		nextValue() {
			value++;
			return value;
		}
	}

	const instance = new TestClass();
	assert.ok(Object.hasOwn(instance, 'nextValue'));

	const methodBeforeCall = instance.nextValue;
	assert.equal(instance.nextValue(), 1);
	assert.equal(instance.nextValue(), 1);
	assert.ok(Object.hasOwn(instance, 'nextValue'));
	assert.equal(instance.nextValue, methodBeforeCall);

	const descriptor = Object.getOwnPropertyDescriptor(instance, 'nextValue');
	assert.ok(descriptor);
	assert.equal(descriptor?.enumerable, false);
	assert.ok(descriptor?.configurable);
	assert.ok(descriptor?.writable);
	assert.deepEqual(Object.keys(instance), ['value']);
	assert.deepEqual({...instance}, {value: 1});
});

test('memoizeDecorator() keeps instance method caches isolated per instance', () => {
	let value = 0;

	class TestClass {
		@memoizeDecorator()
		nextValue(key: string) {
			value++;
			return `${key}-${value}`;
		}
	}

	const firstInstance = new TestClass();
	const secondInstance = new TestClass();

	assert.notStrictEqual(firstInstance.nextValue, secondInstance.nextValue);
	assert.equal(firstInstance.nextValue('a'), 'a-1');
	assert.equal(secondInstance.nextValue('a'), 'a-2');
	assert.ok(memoizeIsCached(firstInstance.nextValue, 'a'));
	assert.ok(memoizeIsCached(secondInstance.nextValue, 'a'));

	memoizeClear(firstInstance.nextValue);
	assert.equal(memoizeIsCached(firstInstance.nextValue, 'a'), false);
	assert.ok(memoizeIsCached(secondInstance.nextValue, 'a'));
	assert.equal(firstInstance.nextValue('a'), 'a-3');
	assert.equal(secondInstance.nextValue('a'), 'a-2');
});

test('memoizeDecorator() memoizes inherited methods per instance', () => {
	let value = 0;

	class BaseClass {
		@memoizeDecorator()
		nextValue() {
			value++;
			return `${this.constructor.name}-${value}`;
		}
	}

	class ChildClass extends BaseClass {}

	const baseInstance = new BaseClass();
	const childInstance = new ChildClass();

	assert.ok(Object.hasOwn(baseInstance, 'nextValue'));
	assert.ok(Object.hasOwn(childInstance, 'nextValue'));
	assert.equal(baseInstance.nextValue(), 'BaseClass-1');
	assert.equal(baseInstance.nextValue(), 'BaseClass-1');
	assert.equal(childInstance.nextValue(), 'ChildClass-2');
	assert.equal(childInstance.nextValue(), 'ChildClass-2');
	assert.ok(Object.hasOwn(childInstance, 'nextValue'));
});

test('memoizeDecorator() preserves subclass overrides', () => {
	let baseValue = 0;
	let childValue = 0;

	class BaseClass {
		@memoizeDecorator()
		value() {
			baseValue++;
			return `base-${baseValue}`;
		}
	}

	class ChildClass extends BaseClass {
		override value() {
			childValue++;
			return `child-${childValue}`;
		}
	}

	const baseInstance = new BaseClass();
	assert.equal(baseInstance.value(), 'base-1');
	assert.equal(baseInstance.value(), 'base-1');

	const childInstance = new ChildClass();
	assert.equal(childInstance.value(), 'child-1');
	assert.equal(childInstance.value(), 'child-2');
});

test('memoizeDecorator() does not touch overridden accessors during super()', () => {
	class BaseClass {
		@memoizeDecorator()
		value() {
			return 'base';
		}
	}

	class ChildClass extends BaseClass {
		isInitialized = false;

		constructor() {
			super();
			this.isInitialized = true;
		}

		override get value() {
			if (!this.isInitialized) {
				throw new Error('constructor has not finished');
			}

			return () => 'child';
		}
	}

	const instance = new ChildClass();
	assert.equal(instance.value(), 'child');
});

test('memoizeDecorator() preserves the method name', () => {
	class TestClass {
		@memoizeDecorator()
		static nextStaticValue(key: string) {
			return key;
		}

		@memoizeDecorator()
		nextValue(key: string) {
			return key;
		}
	}

	const instance = new TestClass();

	// `Function#bind` renames a function to "bound <name>", and that name was being copied onto the installed method, so the name changed between the prototype and the instance.
	assert.equal((TestClass.prototype as any).nextValue.name, 'nextValue');
	assert.equal((instance as any).nextValue.name, 'nextValue');
	assert.equal((TestClass as any).nextStaticValue.name, 'nextStaticValue');
});

test('memoizeDecorator() keeps extracted methods bound to their instance', () => {
	class TestClass {
		count = 0;

		@memoizeDecorator()
		nextValue(key: string) {
			this.count++;
			return `${this.count}-${key}`;
		}
	}

	const firstInstance = new TestClass();
	const secondInstance = new TestClass();
	const {nextValue} = firstInstance;

	assert.equal(nextValue('a'), '1-a');
	assert.equal(nextValue('a'), '1-a');
	assert.equal(firstInstance.count, 1);
	assert.equal(secondInstance.count, 0);
	assert.equal(secondInstance.nextValue('a'), '1-a');
	assert.ok(memoizeIsCached(nextValue, 'a'));
	assert.ok(memoizeIsCached(secondInstance.nextValue, 'a'));

	memoizeClear(nextValue);
	assert.equal(memoizeIsCached(nextValue, 'a'), false);
	assert.ok(memoizeIsCached(secondInstance.nextValue, 'a'));
	assert.equal(nextValue('a'), '2-a');
	assert.equal(secondInstance.nextValue('a'), '1-a');
});

test('memoizeDecorator() keeps extracted static methods bound to their class', () => {
	class BaseClass {
		static count = 0;

		@memoizeDecorator()
		static nextValue(key: string) {
			this.count ??= 0;
			this.count++;
			return `${this.name}-${this.count}-${key}`;
		}

		value = 0;
	}

	class ChildClass extends BaseClass {
		static count = 0;
	}

	const {nextValue} = BaseClass;

	assert.equal(nextValue('a'), 'BaseClass-1-a');
	assert.equal(nextValue('a'), 'BaseClass-1-a');
	assert.equal(BaseClass.count, 1);
	assert.equal(ChildClass.count, 0);
});

test('memoizeDecorator() utilities work with extracted static methods', () => {
	class BaseClass {
		static count = 0;
		@memoizeDecorator()
		static nextValue(key: string) {
			this.count ??= 0;
			this.count++;
			return `${this.name}-${this.count}-${key}`;
		}

		value = 0;
	}

	class ChildClass extends BaseClass {}

	const {nextValue} = ChildClass;

	assert.equal(nextValue('a'), 'ChildClass-1-a');
	assert.equal(BaseClass.nextValue('a'), 'BaseClass-1-a');
	assert.ok(memoizeIsCached(nextValue, 'a'));
	assert.ok(memoizeIsCached(BaseClass.nextValue, 'a'));

	memoizeClear(nextValue);
	assert.equal(memoizeIsCached(nextValue, 'a'), false);
	assert.ok(memoizeIsCached(BaseClass.nextValue, 'a'));
	assert.equal(nextValue('a'), 'ChildClass-2-a');
	assert.equal(BaseClass.nextValue('a'), 'BaseClass-1-a');
});

test('memoizeDecorator() supports a symbol-named method', () => {
	// The installed property is keyed by `context.name`, which is a symbol here, so the name is not usable to look the method back up.
	const key = Symbol('nextValue');
	let value = 0;

	class TestClass {
		@memoizeDecorator()
		[key](name: string) {
			value++;
			return `${name}-${value}`;
		}
	}

	const instance = new TestClass();
	assert.equal(instance[key]('a'), 'a-1');
	assert.equal(instance[key]('a'), 'a-1');
	assert.ok(memoizeIsCached(instance[key], 'a'));
	assert.ok(Object.hasOwn(instance, key));
	assert.equal((instance as any)[key].name, '[nextValue]');
});

test('memoizeDecorator() memoizes on the prototype when called there', () => {
	// Every instance gets its own installed method, so the prototype's own copy is only reached by calling it as a method on the prototype.
	let value = 0;

	class TestClass {
		@memoizeDecorator()
		nextValue(key: string) {
			value++;
			return `${key}-${value}`;
		}
	}

	assert.equal(TestClass.prototype.nextValue('a'), 'a-1');
	assert.equal(TestClass.prototype.nextValue('a'), 'a-1');
	assert.equal(TestClass.prototype.nextValue('b'), 'b-2');
});

test('memoizeDecorator() rejects private methods', () => {
	assert.throws(() => class TestClass {
		@memoizeDecorator()
		#nextValue() {
			return Math.random();
		}

		value() {
			return this.#nextValue();
		}
	}, {
		message: 'The `memoizeDecorator` method decorator does not support private methods.',
		name: 'TypeError',
	});
});

test('memoizeDecorator() rejects setters', () => {
	assert.throws(() => class TestClass {
		value = 0;

		get nextValue() {
			return this.value;
		}

		// A setter was treated as a getter, so it ran once with no arguments and every later assignment was silently dropped.
		@memoizeDecorator() // @ts-expect-error -- Setters are not supported.
		set nextValue(newValue: number) {
			this.value = newValue;
		}
	}, {
		message: 'The `memoizeDecorator` method decorator only supports methods and getters, but was applied to `setter`.',
		name: 'TypeError',
	});
});

test('memoizeDecorator() rejects fields and names the kind', () => {
	// The guard that rejects setters also catches a field, which was reported as a setter and so pointed at the wrong thing.
	assert.throws(() => class TestClass {
		@memoizeDecorator() // @ts-expect-error -- Fields are not supported.
		value = 1;
	}, {
		message: 'The `memoizeDecorator` method decorator only supports methods and getters, but was applied to `field`.',
		name: 'TypeError',
	});
});

test('memoizeDecorator() rejects a custom cache', () => {
	// A decorated member is memoized once per receiver, so a single shared cache would let one instance be served another instance's result.
	assert.throws(() => class TestClass {
		@memoizeDecorator({cache: new Map()})
		compute() {
			return 1;
		}
	}, {
		name: 'TypeError',
		message: 'The `cache` option is not supported by `memoizeDecorator()`, which memoizes each receiver separately.',
	});
});

test('memoizeDecorator() rejects a custom cache for getters too', () => {
	assert.throws(() => class TestClass {
		@memoizeDecorator({cache: new Map()})
		get value() {
			return 1;
		}
	}, {
		name: 'TypeError',
		message: 'The `cache` option is not supported by `memoizeDecorator()`, which memoizes each receiver separately.',
	});
});

test('memoizeDecorator() keeps the default cache separate per instance', () => {
	// Guards the behavior the `cache` rejection above protects.
	let index = 0;

	class TestClass {
		constructor(readonly id: string) {
			// Empty.
		}

		@memoizeDecorator()
		compute() {
			index++;
			return `${this.id}-${index}`;
		}
	}

	const first = new TestClass('first');
	const second = new TestClass('second');

	assert.equal(first.compute(), 'first-1');
	assert.equal(second.compute(), 'second-2');
	assert.equal(first.compute(), 'first-1');
});

test('memoizeDecorator() applies cacheKey to methods', () => {
	let calls = 0;

	class TestClass {
		@memoizeDecorator({cacheKey: arguments_ => arguments_.join(':')})
		join(first: string, second: string) {
			calls++;
			return `${first}-${second}`;
		}
	}

	const instance = new TestClass();
	assert.equal(instance.join('a', 'b'), 'a-b');
	assert.equal(instance.join('a', 'b'), 'a-b');
	assert.equal(calls, 1);

	// The default key is only the first argument, which would return `a-b` here.
	assert.equal(instance.join('a', 'c'), 'a-c');
	assert.equal(calls, 2);
});

test('memoizeDecorator() applies maxAge to methods per instance', async () => {
	let value = 0;

	class TestClass {
		@memoizeDecorator({maxAge: 50})
		nextValue(key: string) {
			value++;
			return `${key}-${value}`;
		}
	}

	const firstInstance = new TestClass();
	const secondInstance = new TestClass();

	assert.equal(firstInstance.nextValue('a'), 'a-1');
	assert.equal(firstInstance.nextValue('a'), 'a-1');
	assert.equal(secondInstance.nextValue('a'), 'a-2');
	assert.equal(secondInstance.nextValue('a'), 'a-2');

	await setTimeout(70);

	assert.equal(firstInstance.nextValue('a'), 'a-3');
	assert.equal(secondInstance.nextValue('a'), 'a-4');
});

test('memoizeClear() works with memoizeDecorator()', () => {
	let value = 0;

	class TestClass {
		@memoizeDecorator()
		nextValue() {
			value++;
			return value;
		}
	}

	const instance = new TestClass();
	assert.equal(instance.nextValue(), 1);
	assert.equal(instance.nextValue(), 1);
	memoizeClear(instance.nextValue);
	assert.equal(instance.nextValue(), 2);
});

test('memoizeIsCached() works with memoizeDecorator()', () => {
	let value = 0;

	class TestClass {
		@memoizeDecorator()
		nextValue(key: string) {
			value++;
			return `${key}-${value}`;
		}
	}

	const instance = new TestClass();
	assert.equal(memoizeIsCached(instance.nextValue, 'a'), false);
	assert.equal(instance.nextValue('a'), 'a-1');
	assert.ok(memoizeIsCached(instance.nextValue, 'a'));
	assert.equal(memoizeIsCached(instance.nextValue, 'b'), false);
});
