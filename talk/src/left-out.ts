export const LEFT_OUT = 'Some of the media could not be exported.';

export const leftOutOf = (message = ''): string => (message.includes(LEFT_OUT) ? LEFT_OUT : '');
