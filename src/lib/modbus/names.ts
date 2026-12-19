/** Names of the function codes, for log messages */
export const FUNCTION_NAMES: { readonly [fc: number]: string } = {
    1: 'read coils',
    2: 'read discrete inputs',
    3: 'read holding registers',
    4: 'read input registers',
    5: 'write single coil',
    6: 'write single register',
    15: 'write multiple coils',
    16: 'write multiple registers',
};

/** Texts of the Modbus exception codes */
export const EXCEPTION_MESSAGES: { readonly [code: number]: string } = {
    0x01: 'ILLEGAL FUNCTION',
    0x02: 'ILLEGAL DATA ADDRESS',
    0x03: 'ILLEGAL DATA VALUE',
    0x04: 'SLAVE DEVICE FAILURE',
    0x05: 'ACKNOWLEDGE',
    0x06: 'SLAVE DEVICE BUSY',
    0x08: 'MEMORY PARITY ERROR',
    0x0a: 'GATEWAY PATH UNAVAILABLE',
    0x0b: 'GATEWAY TARGET DEVICE FAILED TO RESPOND',
};
