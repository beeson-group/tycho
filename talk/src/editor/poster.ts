import { paperOf } from '../paper.ts';

const OF_A_TALK = /^(steps|stack|play|preview|navigate|slide)\.|^(insert\.stack|view\.(steps|notes|lightTable|navigator)|toolbar\.view|app\.slides|arrange\.everyTab|figure\.(autoplay|startOnClick|loop|muted)|file\.(logos|present|presentStart|export\.pptx))$/;

export const isPoster = (): boolean => !!paperOf(document.body);
export const shownOnPoster = (id: string): boolean => !OF_A_TALK.test(id);
