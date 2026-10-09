import assert from 'node:assert/strict';
import test from 'node:test';
import { accountDetails, accountInitial } from '../src/account.ts';

test('the account line shows the snapshot region and UID, never a fixed one', () => {
    assert.equal(accountDetails('prod_gf_eu', '123'), 'Europe · UID 123');
    assert.equal(accountDetails('prod_gf_us', '456'), 'America · UID 456');
    assert.equal(accountDetails('prod_gf_new', '1'), 'prod_gf_new · UID 1');
    assert.equal(accountDetails(null, '1'), 'UID 1');
    assert.equal(accountDetails(undefined, '1'), 'UID 1');
});

test('the avatar initial comes from the nickname', () => {
    assert.equal(accountInitial('proxy'), 'P');
    assert.equal(accountInitial('  Belle'), 'B');
    assert.equal(accountInitial('🐰Rabbit'), '🐰');
    assert.equal(accountInitial(''), '?');
    assert.equal(accountInitial(null), '?');
    assert.equal(accountInitial(undefined), '?');
});
