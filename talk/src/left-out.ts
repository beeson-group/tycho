export const LEFT_OUT = '';

export const leftOutOf = (message = '', leftOut = LEFT_OUT): string => (leftOut && message.includes(leftOut) ? leftOut : '');
