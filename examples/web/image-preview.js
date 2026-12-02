export function bindImagePreview(container, dialog) {
  const preview = dialog.querySelector('img');
  container.addEventListener('click', (event) => {
    const button = event.target.closest?.('.message-image-button');
    if (!button) return;
    const image = button.querySelector('img');
    preview.src = image.src;
    preview.alt = image.alt;
    dialog.showModal();
  });
  dialog.querySelector('button').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener('close', () => preview.removeAttribute('src'));
}
