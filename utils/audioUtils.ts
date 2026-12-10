
export function createPcmChunk(inputData: Float32Array, inputSampleRate: number, targetSampleRate = 16000): string {
    let pcm16: Int16Array;
    if (inputSampleRate === targetSampleRate) {
        pcm16 = new Int16Array(inputData.length);
        for (let i = 0; i < inputData.length; i++) {
            const s = Math.max(-1, Math.min(1, inputData[i]));
            pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }
    } else {
        const ratio = inputSampleRate / targetSampleRate;
        const targetLength = Math.floor(inputData.length / ratio);
        pcm16 = new Int16Array(targetLength);
        for (let i = 0; i < targetLength; i++) {
            const originIndex = Math.floor(i * ratio);
            const s = Math.max(-1, Math.min(1, inputData[originIndex]));
            pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
        }
    }
    return encode(new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength));
}

export function encode(bytes: Uint8Array): string {
    let binary = '';
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
}

export function decode(base64: string): Uint8Array {
    const binaryString = atob(base64);
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
        bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes;
}

export async function decodeAudioData(
    data: Uint8Array,
    ctx: AudioContext,
    sampleRate: number,
    numChannels: number,
): Promise<AudioBuffer> {
    const dataInt16 = new Int16Array(data.buffer, data.byteOffset, Math.floor(data.byteLength / 2));
    const frameCount = dataInt16.length / numChannels;
    const buffer = ctx.createBuffer(numChannels, frameCount, sampleRate);

    for (let channel = 0; channel < numChannels; channel++) {
        const channelData = buffer.getChannelData(channel);
        for (let i = 0; i < frameCount; i++) {
            channelData[i] = dataInt16[i * numChannels + channel] / 32768.0;
        }
    }
    return buffer;
}
