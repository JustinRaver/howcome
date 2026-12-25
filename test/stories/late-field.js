class Widget {
  constructor(options) {
    this.apply(options);
  }
}

class Panel extends Widget {
  title = 'untitled';
  apply({ title }) {
    this.title = title;
  }
}

const panel = new Panel({ title: 'Orders' });
if (panel.title !== 'Orders') throw new Error(`The title is ${panel.title}`);
