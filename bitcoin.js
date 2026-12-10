/** Legacy and SegWit Bitcoin transaction layout. */

import { COLORS, b2h, readUInt32LE, readUInt64LE, readVarInt, reverseHex } from './utils.js';

export function decodeBitcoin(bytes) {
  if (!bytes.length) throw new Error('The transaction is empty.');

  const segments = [];
  let offset = 0;

  const addSegment = (label, value, length, color) => {
    if (offset + length > bytes.length) {
      throw new Error('Unexpected end of transaction hex while reading ' + label);
    }
    segments.push({
      id: segments.length,
      label,
      value,
      start: offset,
      end: offset + length,
      color
    });
    offset += length;
  };

  const version = readUInt32LE(bytes, offset);
  addSegment('Version', `${version} (0x${b2h(bytes.slice(offset, offset + 4))})`, 4, COLORS.version);

  let isSegwit = false;
  if (bytes[offset] === 0x00 && bytes[offset + 1] === 0x01) {
    isSegwit = true;
    addSegment('SegWit Marker & Flag', '0x0001 (BIP-141 Witness Tx)', 2, COLORS.flag);
  }

  const inputCount = readVarInt(bytes, offset);
  addSegment('Input Count (VarInt)', `${inputCount.value} input(s)`, inputCount.size, COLORS.input);

  for (let index = 0; index < inputCount.value; index++) {
    addSegment(`Input #${index} Previous TXID`, reverseHex(bytes.slice(offset, offset + 32)), 32, COLORS.input);
    addSegment(`Input #${index} Output Index (vout)`, `${readUInt32LE(bytes, offset)}`, 4, COLORS.input);

    const scriptLength = readVarInt(bytes, offset);
    addSegment(`Input #${index} ScriptSig Length`, `${scriptLength.value} bytes`, scriptLength.size, COLORS.input);

    if (scriptLength.value > 0) {
      addSegment(
        `Input #${index} ScriptSig`,
        b2h(bytes.slice(offset, offset + scriptLength.value)),
        scriptLength.value,
        COLORS.input
      );
    } else {
      segments.push({
        id: segments.length,
        label: `Input #${index} ScriptSig`,
        value: '(empty — SegWit witness used)',
        start: offset,
        end: offset,
        color: COLORS.input
      });
    }

    addSegment(`Input #${index} Sequence`, `0x${b2h(bytes.slice(offset, offset + 4))}`, 4, COLORS.input);
  }

  const outputCount = readVarInt(bytes, offset);
  addSegment('Output Count (VarInt)', `${outputCount.value} output(s)`, outputCount.size, COLORS.output);

  for (let index = 0; index < outputCount.value; index++) {
    const satoshis = readUInt64LE(bytes, offset);
    addSegment(
      `Output #${index} Value`,
      `${satoshis.toString()} sats (${(Number(satoshis) / 1e8).toFixed(8)} BTC)`,
      8,
      COLORS.output
    );

    const scriptLength = readVarInt(bytes, offset);
    addSegment(`Output #${index} ScriptPubKey Length`, `${scriptLength.value} bytes`, scriptLength.size, COLORS.output);
    addSegment(
      `Output #${index} ScriptPubKey`,
      b2h(bytes.slice(offset, offset + scriptLength.value)),
      scriptLength.value,
      COLORS.output
    );
  }

  if (isSegwit) {
    for (let index = 0; index < inputCount.value; index++) {
      const stackItems = readVarInt(bytes, offset);
      addSegment(
        `Input #${index} Witness Stack Count`,
        `${stackItems.value} item(s)`,
        stackItems.size,
        COLORS.witness
      );

      for (let witnessIndex = 0; witnessIndex < stackItems.value; witnessIndex++) {
        const itemLength = readVarInt(bytes, offset);
        addSegment(
          `Input #${index} Witness[${witnessIndex}] Length`,
          `${itemLength.value} bytes`,
          itemLength.size,
          COLORS.witness
        );
        addSegment(
          `Input #${index} Witness[${witnessIndex}] Data`,
          b2h(bytes.slice(offset, offset + itemLength.value)),
          itemLength.value,
          COLORS.witness
        );
      }
    }
  }

  addSegment('Locktime', `${readUInt32LE(bytes, offset)}`, 4, COLORS.lock);

  if (offset < bytes.length) {
    addSegment('Trailing / Extra Bytes', b2h(bytes.slice(offset)), bytes.length - offset, COLORS.muted);
  }

  return segments;
}
