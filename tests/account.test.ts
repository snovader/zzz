import { expect, test } from 'hypotes';
import { accountDetails, accountInitial } from '../src/account.ts';

test('the account line shows the snapshot region and UID, never a fixed one', () => {
    expect(accountDetails('prod_gf_eu', '123')).toBe('Europe · UID 123');
    expect(accountDetails('prod_gf_us', '456')).toBe('America · UID 456');
    expect(accountDetails('prod_gf_new', '1')).toBe('prod_gf_new · UID 1');
    expect(accountDetails(null, '1')).toBe('UID 1');
    expect(accountDetails(undefined, '1')).toBe('UID 1');
});

test('the avatar initial comes from the nickname', () => {
    expect(accountInitial('proxy')).toBe('P');
    expect(accountInitial('  Belle')).toBe('B');
    expect(accountInitial('🐰Rabbit')).toBe('🐰');
    expect(accountInitial('')).toBe('?');
    expect(accountInitial(null)).toBe('?');
    expect(accountInitial(undefined)).toBe('?');
});
