/** Tron protobuf transactions and TRC-20 transfer decoration. */

import { tronTokenMeta } from './tokens.js';
import {
  COLORS,
  b2h,
  formatTimestamp,
  formatUnits,
  readProtobufFields,
  sha256,
  tronBase58
} from './utils.js';

const CONTRACT_TYPES = {
  1: 'TransferContract (TRX transfer)',
  2: 'TransferAssetContract (TRC10)',
  4: 'VoteWitnessContract',
  11: 'FreezeBalanceContract',
  12: 'UnfreezeBalanceContract',
  13: 'WithdrawBalanceContract',
  30: 'CreateSmartContract',
  31: 'TriggerSmartContract (contract call)',
  54: 'FreezeBalanceV2Contract',
  55: 'UnfreezeBalanceV2Contract'
};

const TRC20_SELECTORS = {
  a9059cbb: 'transfer',
  '095ea7b3': 'approve',
  '23b872dd': 'transferFrom'
};

function trxAmount(value) {
  return `${value} sun (${(Number(value) / 1e6).toFixed(6)} TRX)`;
}

function decodeUtf8(bytes) {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch (error) {
    return null;
  }
}

async function tronTransfer(contract, callData) {
  if (!contract || !callData || callData.length < 68) return null;
  const selector = b2h(callData.slice(0, 4));
  if (!TRC20_SELECTORS[selector]) return null;

  const wordAt = index => callData.slice(4 + 32 * index, 36 + 32 * index);
  const addressAt = async index => tronBase58(
    Uint8Array.from([0x41, ...wordAt(index).slice(12)])
  );
  const amountIndex = selector === '23b872dd' ? 2 : 1;
  const rawAmount = BigInt('0x' + (b2h(wordAt(amountIndex)) || '0'));

  const token = await tronTokenMeta(contract);
  const decimals = token ? token.dec : 6;
  const symbol = (token && token.sym) || 'TRC-20 token';
  const amount = rawAmount >= (1n << 255n)
    ? 'an unlimited amount of ' + symbol
    : formatUnits(rawAmount.toString(), decimals) + ' ' + symbol;
  const decimalsText = token ? decimals + ' decimals' : 'decimals not read, 6 assumed';

  const where = selector === '23b872dd'
    ? `from ${await addressAt(0)} to ${await addressAt(1)}`
    : selector === 'a9059cbb'
      ? `to ${await addressAt(0)}`
      : `for ${await addressAt(0)} (approval, no tokens move now)`;

  return {
    contract: `${symbol} (${contract}, ${decimalsText})`,
    text: `${amount} ${where}`
  };
}

export async function decodeTron(bytes) {
  if (!bytes.length) throw new Error('The Tron transaction is empty.');

  const segments = [];
  const add = (label, value, start, end, color) => {
    segments.push({ id: segments.length, label, value, start, end, color });
  };

  const wordAt = (callData, index) => callData.slice(4 + 32 * index, 36 + 32 * index);
  const addressAt = async (callData, index) => tronBase58(
    Uint8Array.from([0x41, ...wordAt(callData, index).slice(12)])
  );
  const amountAt = (callData, index) => BigInt('0x' + (b2h(wordAt(callData, index)) || '0'));

  const describeCall = async callData => {
    const largeAmount = value => value >= (1n << 255n) ? 'unlimited (~2^256)' : value + ' raw units';
    const selector = b2h(callData.slice(0, 4));
    if (selector === 'a9059cbb' && callData.length === 68) {
      return `transfer(to ${await addressAt(callData, 0)}, ${largeAmount(amountAt(callData, 1))})`;
    }
    if (selector === '095ea7b3' && callData.length === 68) {
      return `approve(spender ${await addressAt(callData, 0)}, ${largeAmount(amountAt(callData, 1))})`;
    }
    if (selector === '23b872dd' && callData.length === 100) {
      return `transferFrom(${await addressAt(callData, 0)} to ${await addressAt(callData, 1)}, ${largeAmount(amountAt(callData, 2))})`;
    }
    return '0x' + b2h(callData);
  };

  let contractType = 0;
  const pending = { contract: null, data: null, at: 0, asset: null };

  const addValueField = async field => {
    const labels = contractType === 1
      ? { 1: 'From (owner)', 2: 'To', 3: 'Amount' }
      : contractType === 2
        ? { 1: 'From (owner)', 2: 'To', 3: 'Asset Name', 4: 'Amount' }
        : contractType === 31
          ? { 1: 'From (owner)', 2: 'Contract Address', 3: 'Call Value', 4: 'Call Data', 5: 'Token Value', 6: 'Token ID' }
          : { 1: 'Owner' };

    let value;
    if (field.wireType === 2) {
      const content = bytes.slice(field.valueStart, field.valueEnd);
      if (contractType === 2 && field.number === 3) {
        pending.asset = decodeUtf8(content) ?? '0x' + b2h(content);
        value = pending.asset;
      } else if (contractType === 31 && field.number === 4) {
        pending.data = content;
        pending.at = field.start;
        value = await describeCall(content);
      } else if (content.length === 21 && content[0] === 0x41) {
        value = await tronBase58(content);
        if (contractType === 31 && field.number === 2) pending.contract = value;
      } else {
        value = '0x' + b2h(content);
      }
    } else if (field.number === 3 && (contractType === 1 || contractType === 31)) {
      value = trxAmount(field.value);
    } else if (field.number === 4 && contractType === 2) {
      value = `${field.value} raw units${pending.asset ? ' of ' + pending.asset : ''}`;
    } else {
      value = String(field.value);
    }

    add(labels[field.number] || `Field #${field.number}`, value, field.start, field.valueEnd, COLORS.output);
  };

  for (const field of readProtobufFields(bytes, 0, bytes.length)) {
    const content = bytes.slice(field.valueStart, field.valueEnd);

    if (field.number === 1) {
      add('Ref Block Bytes', b2h(content), field.start, field.valueEnd, COLORS.version);
    } else if (field.number === 3) {
      add('Ref Block Number', String(field.value), field.start, field.valueEnd, COLORS.version);
    } else if (field.number === 4) {
      add('Ref Block Hash', b2h(content), field.start, field.valueEnd, COLORS.version);
    } else if (field.number === 8) {
      add('Expiration', formatTimestamp(Number(field.value) / 1000), field.start, field.valueEnd, COLORS.lock);
    } else if (field.number === 10) {
      add('Memo / Data', decodeUtf8(content) ?? '0x' + b2h(content), field.start, field.valueEnd, COLORS.flag);
    } else if (field.number === 14) {
      add('Timestamp', formatTimestamp(Number(field.value) / 1000), field.start, field.valueEnd, COLORS.lock);
    } else if (field.number === 18) {
      add('Fee Limit', trxAmount(field.value), field.start, field.valueEnd, COLORS.lock);
    } else if (field.number === 11 && field.wireType === 2) {
      add('Contract (wrapper)', `${field.valueEnd - field.valueStart} bytes`, field.start, field.valueStart, COLORS.input);

      for (const contractField of readProtobufFields(bytes, field.valueStart, field.valueEnd)) {
        if (contractField.number === 1 && contractField.wireType === 0) {
          contractType = Number(contractField.value);
          add(
            'Contract Type',
            CONTRACT_TYPES[contractType] || `type ${contractType}`,
            contractField.start,
            contractField.valueEnd,
            COLORS.output
          );
        } else if (contractField.number === 2 && contractField.wireType === 2) {
          add(
            'Parameter (Any wrapper)',
            `${contractField.valueEnd - contractField.valueStart} bytes`,
            contractField.start,
            contractField.valueStart,
            COLORS.output
          );

          for (const parameterField of readProtobufFields(bytes, contractField.valueStart, contractField.valueEnd)) {
            if (parameterField.number === 1 && parameterField.wireType === 2) {
              add(
                'Type URL',
                decodeUtf8(bytes.slice(parameterField.valueStart, parameterField.valueEnd)) || '?',
                parameterField.start,
                parameterField.valueEnd,
                COLORS.output
              );
            } else if (parameterField.number === 2 && parameterField.wireType === 2) {
              add(
                'Contract Value (wrapper)',
                `${parameterField.valueEnd - parameterField.valueStart} bytes`,
                parameterField.start,
                parameterField.valueStart,
                COLORS.output
              );
              for (const valueField of readProtobufFields(bytes, parameterField.valueStart, parameterField.valueEnd)) {
                await addValueField(valueField);
              }
            } else {
              add(
                `Parameter field #${parameterField.number}`,
                parameterField.wireType === 2
                  ? '0x' + b2h(bytes.slice(parameterField.valueStart, parameterField.valueEnd))
                  : String(parameterField.value),
                parameterField.start,
                parameterField.valueEnd,
                COLORS.output
              );
            }
          }
        } else {
          add(
            `Contract field #${contractField.number}`,
            contractField.wireType === 2
              ? '0x' + b2h(bytes.slice(contractField.valueStart, contractField.valueEnd))
              : String(contractField.value),
            contractField.start,
            contractField.valueEnd,
            COLORS.output
          );
        }
      }
    } else {
      add(
        `Field #${field.number}`,
        field.wireType === 2 ? '0x' + b2h(content) : String(field.value),
        field.start,
        field.valueEnd,
        COLORS.muted
      );
    }
  }

  if (contractType === 31 && pending.data && pending.contract) {
    const transfer = await tronTransfer(pending.contract, pending.data);
    if (transfer) {
      add('Token Contract', transfer.contract, pending.at, pending.at + pending.data.length, COLORS.witness);
      add('Token Transfer', transfer.text, pending.at, pending.at + pending.data.length, COLORS.output);
    }
  }

  return { segments, id: b2h(await sha256(bytes)) };
}
