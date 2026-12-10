/** Error of a scene file (version 3): a Chinese sentence that names the file, the object path, the component and the field. */
export class SceneFormatError extends Error {
  constructor(message: string, readonly file: string = '', readonly where: string = '') {
    super(message)
    this.name = 'SceneFormatError'
  }
}
