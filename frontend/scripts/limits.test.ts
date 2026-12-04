import { expect, test } from 'bun:test';
import { errorCodesOf, limitsOf } from './limits';

test('reads request bodies and query parameters into rules by operation and path', () => {
	const doc = {
		paths: {
			'/things': {
				post: {
					operationId: 'op',
					requestBody: {
						content: { 'application/json': { schema: { $ref: '#/components/schemas/Thing' } } }
					}
				},
				get: {
					operationId: 'op',
					parameters: [
						{ in: 'query', name: 'q', schema: { type: 'string', maxLength: 100 } },
						{ in: 'path', name: 'id', schema: { type: 'string', maxLength: 9 } }
					]
				}
			}
		},
		components: {
			schemas: {
				Thing: {
					type: 'object',
					required: ['name', 'items', 'nickname'],
					properties: {
						$schema: { type: 'string', format: 'uri', readOnly: true },
						name: { type: 'string', minLength: 1, maxLength: 80 },
						nickname: { type: ['string', 'null'] },
						items: { type: 'array', items: { $ref: '#/components/schemas/Item' } }
					}
				},
				Item: {
					type: 'object',
					properties: {
						unit: { type: ['string', 'null'], maxLength: 30, format: 'int64' },
						count: { type: 'integer', format: 'int64', minimum: 1 }
					}
				}
			}
		}
	};
	expect(limitsOf(doc)).toEqual({
		op: {
			name: { required: true, minLength: 1, maxLength: 80 },
			'items[].count': { integer: true, minimum: 1 },
			'items[].unit': { maxLength: 30 },
			'query.q': { maxLength: 100 }
		}
	});
});

test('reads a multipart form as a body', () => {
	const form = {
		type: 'object',
		properties: {
			text: { type: 'string', maxLength: 9 },
			photo: { type: 'array', maxItems: 4, items: { type: 'string', format: 'binary' } }
		}
	};
	const doc = {
		paths: {
			'/scans': {
				post: {
					operationId: 'scan',
					requestBody: { content: { 'multipart/form-data': { schema: form } } }
				}
			}
		}
	};
	expect(limitsOf(doc)).toEqual({ scan: { text: { maxLength: 9 }, photo: { maxItems: 4 } } });
});

test('leaves null out of a nullable enum', () => {
	const days = { type: ['integer', 'null'], enum: [1, 7, null] };
	const doc = {
		paths: {
			'/shares': {
				post: {
					operationId: 'share',
					requestBody: {
						content: {
							'application/json': { schema: { type: 'object', properties: { days } } }
						}
					}
				}
			}
		}
	};
	expect(limitsOf(doc)).toEqual({ share: { days: { integer: true, enum: [1, 7] } } });
});

test('reads the error codes and refuses a document without them', () => {
	const doc = (code: unknown) => ({
		components: { schemas: { ErrorDetail: { properties: { code } } } }
	});
	expect(errorCodesOf(doc({ type: 'string', enum: ['invalid', 'taken'] }))).toEqual([
		'invalid',
		'taken'
	]);
	expect(() => errorCodesOf(doc({ type: 'string' }))).toThrow();
});

test('every minItems in the API is 1, which is why the app words too_few as missing', async () => {
	const doc = await Bun.file(`${import.meta.dir}/../../docs/user/public/openapi.json`).json();
	const found: number[] = [];
	JSON.stringify(doc, (key, value) => {
		if (key === 'minItems') found.push(value);
		return value;
	});
	expect(found.length).toBeGreaterThan(0);
	expect(found.filter((min) => min !== 1)).toEqual([]);
});
