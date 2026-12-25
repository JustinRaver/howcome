import * as own from './module-namespace.mjs';
const attempt = (run) => {
  try {
    console.log(run());
  } catch (error) {
    console.log(error.name, error.message);
  }
};
const look = () => {
  attempt(() => 'later' in own);
  attempt(() => Reflect.ownKeys(own));
  attempt(() => Object.keys(own));
  attempt(() => delete own.later);
  attempt(() => Reflect.deleteProperty(own, 'later'));
  attempt(() => Reflect.set(own, 'later', 3));
  attempt(() => Reflect.defineProperty(own, 'later', { value: 3 }));
  attempt(() => own.later);
  attempt(() => Object.is(own, own));
};
look();
export let later = 1;
look();
later++;
look();
