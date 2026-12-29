/**
 * Types and known keys for scene.tys, generated from spec/scene.schema.json by scripts/gen-types.mjs.
 * Do not edit. Run `npm run gen:types` after changing the schema.
 */

/**
 * A static text is a label, or a list of labels and subscript and superscript parts, which do not change with the state or the time. (rule `timeline-parts`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "staticText".
 */
export type StaticText =
  | Label
  | (
      | Label
      | {
          /**
           * This text is set as a subscript.
           */
          sub: string;
        }
      | {
          /**
           * This text is set as a superscript.
           */
          sup: string;
        }
    )[];
/**
 * A label is a string in which symbols are written between dollar signs, as in matplotlib, e.g. `Velocity, $\dot{x}_0$`. Letters, digits, spaces, semicolons, and the signs `+ - ± × · = < > ( ) [ ] | / , . : ½` are read between the dollar signs. The first dollar sign is not followed by a space, and the second one is not preceded by a space or followed by a digit. A subscript is written after `_` and a superscript after `^`, with braces around more than one character, e.g. `$x_{10}$`. The Greek letters are the lowercase `\alpha` to `\omega` and the uppercase `\Gamma`, `\Delta`, `\Theta`, `\Lambda`, `\Xi`, `\Pi`, `\Sigma`, `\Upsilon`, `\Phi`, `\Psi`, and `\Omega`. The other commands are `\cdot`, `\times`, `\pm`, `\ln`, `\log`, `\max`, `\mathrm{...}` for upright text, `\frac{...}{...}` for a fraction of symbols without subscripts and superscripts, `\mathcal{L}` for the script L of the libration points, and `\dot{...}` for a dot above one of the letters `a` to `h`, `m` to `p`, `r` to `t`, and `w` to `z`. A symbol with any other command is displayed as its source. A dollar sign is written as `\$`.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "label".
 */
export type Label = string;
/**
 * A scalar is a number, an attribute, or a channel, and the field that contains it determines which forms are allowed. (rule `context-number`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "scalar".
 */
export type Scalar = number | Attr | ChannelRef;
/**
 * An input is a value that the person at the page can change, of kind parameter, choice, or toggle. (rule `input`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "input".
 */
export type Input =
  | {
      /**
       * The kind is "parameter".
       */
      kind: 'parameter';
      /**
       * The input has a value of the parameter with this name, or the number of a member with the built-in parameter @index. (rule `index-channel`)
       */
      parameter: Name;
      /**
       * The value at the start is this finite number.
       */
      default: number;
      /**
       * With "shared", the default, the input has one value for the whole page, and with "per_panel" it has one value per shown panel. (rule `input-scope`)
       */
      scope?: 'shared' | 'per_panel';
    }
  | {
      /**
       * The kind is "choice".
       */
      kind: 'choice';
      /**
       * The strings that the input may have are listed here, each once.
       *
       * @minItems 1
       */
      values: [string, ...string[]];
      /**
       * The text shown for each value is given here, one entry per value. The value itself is shown by default.
       */
      labels?: Label[];
      /**
       * The value at the start is one of the values.
       */
      default: string;
      /**
       * With "shared", the default, the input has one value for the whole page, and with "per_panel" it has one value per shown panel. (rule `input-scope`)
       */
      scope?: 'shared' | 'per_panel';
    }
  | {
      /**
       * The kind is "toggle".
       */
      kind: 'toggle';
      /**
       * The value at the start is true or false.
       */
      default: boolean;
      /**
       * With "shared", the default, the input has one value for the whole page, and with "per_panel" it has one value per shown panel. (rule `input-scope`)
       */
      scope?: 'shared' | 'per_panel';
    }
  | {
      /**
       * The kind is "number".
       */
      kind: 'number';
      /**
       * The lower bound of the allowed numbers is finite and strictly below max.
       */
      min: number;
      /**
       * The upper bound of the allowed numbers is finite and strictly above min.
       */
      max: number;
      /**
       * The slider step size is a positive finite number when given.
       */
      step?: number;
      /**
       * The value at the start is a finite number in [min, max].
       */
      default: number;
      /**
       * With "shared", the default, the input has one value for the whole page, and with "per_panel" it has one value per shown panel. (rule `input-scope`)
       */
      scope?: 'shared' | 'per_panel';
    }
  | {
      /**
       * The kind is "points_2d".
       */
      kind: 'points_2d';
      /**
       * The list of [x, y] pairs at the start.
       */
      default: Points2DValue;
      /**
       * The least number of points allowed is a nonnegative integer, and 0 by default.
       */
      min_points?: number;
      /**
       * The greatest number of points allowed is an integer of at least min_points, and 6 by default.
       */
      max_points?: number;
      /**
       * The bounding box of the 2D picker pad is [[x_min, x_max], [y_min, y_max]].
       *
       * @minItems 2
       * @maxItems 2
       */
      bounds?: [[number, number], [number, number]];
      /**
       * With "shared", the default, the input has one value for the whole page, and with "per_panel" it has one value per shown panel. (rule `input-scope`)
       */
      scope?: 'shared' | 'per_panel';
    };
/**
 * An identifier consists of ASCII letters, digits, underscores, dots, and hyphens, with at least one character. (rule `identifier`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "id".
 */
export type Id = string;
/**
 * A layer is one thing displayed in a panel, and its kind says what.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "layer".
 */
export type Layer =
  | {
      /**
       * The kind is "trajectories".
       */
      kind: 'trajectories';
      /**
       * The trajectories are taken from the set that this query resolves to. (rule `set-query`)
       */
      sets: SetQuery;
      /**
       * The members of the set that are displayed are selected here. (rule `members`)
       */
      members: MemberRef;
      /**
       * With "none", the default, the whole trajectory is displayed. With "grow", it grows to the moving point, and with "trail", a trail follows the point. (rule `panel`)
       */
      reveal?: 'none' | 'grow' | 'trail';
      /**
       * The trail is given here, and it is required when reveal is "trail".
       */
      trail?: Trail;
      /**
       * With a head, the moving point is displayed as a marker. True gives the default marker, and false or an absent head gives none. (rule `head`)
       */
      head?:
        | boolean
        | {
            /**
             * The head is displayed in this color, and in the color of the layer at this point by default.
             */
            color?: Color;
            /**
             * The width of the head is given in CSS pixels, or keyframed, and it is 9 by default.
             */
            size?: Size;
            /**
             * A head that would be wider than this length, in the unit of the display frame, is displayed as wide as this length, together with its glow. Under a perspective camera, the length is taken at the point the camera looks at. (rule `head`)
             */
            max_size?: number;
            /**
             * The shape is "disc", the default, "ring", "square", "diamond", "triangle", "star", "cross", "plus", or "soft", a disc that fades from its center to its edge.
             */
            shape?:
              | 'disc'
              | 'ring'
              | 'square'
              | 'diamond'
              | 'triangle'
              | 'star'
              | 'cross'
              | 'plus'
              | 'soft';
            /**
             * A filled shape is outlined in this color when it is given.
             */
            edge?: Color;
            /**
             * The width of the outline, or of the stroke of a ring, a cross, or a plus, is given in CSS pixels. By default it is 1 for a filled shape with an edge, and a sixth of the size, at least 1, for a ring, a cross, or a plus.
             */
            edge_width?: number | Keyframed;
            /**
             * The opacity is in [0, 1], or keyframed, and 1 by default.
             */
            opacity?: Opacity;
            /**
             * A disc is displayed behind the head while the channel of the member is positive, e.g. the plume of a thruster.
             */
            glow?: {
              /**
               * The glow is shown while the channel with this name is positive, and the set carries it.
               */
              channel: Name;
              /**
               * The glow is displayed in this color, and in #d62728 by default.
               */
              color?: Color;
              /**
               * The diameter of the glow is given in CSS pixels, and it is 2.4 times the size of the head by default.
               */
              size?: number;
              /**
               * The opacity of the glow is in [0, 1], and it is 0.35 by default.
               */
              opacity?: number;
            };
          };
      /**
       * In mode epoch, "clamp", the default, keeps a member at its first sample before it starts, and "hidden" hides it. (rule `before-after`)
       */
      before?: 'clamp' | 'hidden';
      /**
       * In mode epoch, "clamp", the default, keeps a member at its last sample after it ends, and "hidden" hides it. (rule `before-after`)
       */
      after?: 'clamp' | 'hidden';
      /**
       * With "own", the default, each sample is transformed in its own context. With "reference", it is transformed in the context of the reference trajectory. (rule `read-from`)
       */
      read_from?: 'own' | 'reference';
      /**
       * With false, the layer is displayed but left out of the camera fit. The default is true.
       */
      fit?: boolean;
      /**
       * The color of the layer is the foreground of the theme by default.
       */
      color?: ColorSpec;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The width of the line is given in CSS pixels, and it is 1 by default.
       */
      width?: number;
      /**
       * One member is displayed more prominently, the one that an input of kind parameter selects. (rule `members`)
       */
      highlight?: {
        /**
         * The highlighted member is selected by the input of kind parameter with this id.
         */
        input: Id;
        /**
         * The width of the highlighted line is given in CSS pixels, and it is the width of the layer by default.
         */
        width?: number;
        /**
         * The opacity of the highlighted line is in [0, 1], and it is 1 by default.
         */
        opacity?: number;
        /**
         * The neighbors of the highlighted member are also brightened, with a Gaussian falloff in the parameter.
         */
        kernel?: {
          /**
           * The width of the kernel is a fraction of the extent of the parameter over the set, in (0, 1].
           */
          width: number;
          /**
           * The opacity at the center of the kernel is in [0, 1], and the opacity of the layer stays the floor.
           */
          opacity: number;
        };
      };
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
      /**
       * With a layer clock, the fractions along are computed by a channel of the layer's own. (rule `layer-clock`)
       */
      clock?: LayerClock;
      /**
       * With false, only the heads are displayed, e.g. for a cloud of moving points. The default is true.
       */
      line?: boolean;
      /**
       * With true, each pixel that the lines cover is blended once at the opacity of the layer, so that overlaps do not build up. The default is false.
       */
      group_opacity?: boolean;
      /**
       * The line is dashed with dashes of on and gaps of off CSS pixels, given as [on, off].
       *
       * @minItems 2
       * @maxItems 2
       */
      dash?: [number, number];
      /**
       * Under a 2d camera, the area between the line and a base line is shaded where the line lies above the base.
       */
      fill?: {
        /**
         * The base line lies at this value of the second axis of the plane, and at 0 by default.
         */
        base?: number;
        /**
         * The fill is displayed in this color, and by default in the color of the layer when that is fixed, or in the foreground of the theme otherwise.
         */
        color?: Color;
        /**
         * The opacity of the fill is in [0, 1], and it is 0.25 by default.
         */
        opacity?: number;
      };
    }
  | {
      /**
       * The kind is "arrow".
       */
      kind: 'arrow';
      /**
       * The trajectories are taken from the set that this query resolves to. (rule `set-query`)
       */
      sets: SetQuery;
      /**
       * The members of the set that are displayed are selected here. (rule `members`)
       */
      members: MemberRef;
      /**
       * The components of the vector are read from the two or three channels with these names, in the frame of the set. The channel @index is not allowed. (rule `arrow`)
       *
       * @minItems 2
       * @maxItems 3
       */
      vector: [Name, Name] | [Name, Name, Name];
      /**
       * The arrow is the vector times this constant scalar, in units of the frame. The default is 1. (rule `arrow`)
       */
      scale?: ConstantScalar;
      /**
       * In mode epoch, "clamp", the default, keeps a member at its first sample before it starts, and "hidden" hides it. (rule `before-after`)
       */
      before?: 'clamp' | 'hidden';
      /**
       * In mode epoch, "clamp", the default, keeps a member at its last sample after it ends, and "hidden" hides it. (rule `before-after`)
       */
      after?: 'clamp' | 'hidden';
      /**
       * The arrow is displayed in this color, and in the foreground of the theme by default.
       */
      color?: Color;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The width of the shaft is given in CSS pixels, and it is 1 by default.
       */
      width?: number;
      /**
       * The arrowhead is a filled triangle at the tip, 0.8 times as wide as it is long.
       */
      head?: {
        /**
         * The length of the arrowhead is given in CSS pixels, and it is 10 by default.
         */
        size?: number;
      };
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
      /**
       * With a layer clock, the fractions along are computed by a channel of the layer's own. (rule `layer-clock`)
       */
      clock?: LayerClock;
    }
  | {
      /**
       * The kind is "inset_box".
       */
      kind: 'inset_box';
      /**
       * The rectangle is the one shown by the first shown panel of the declared panel with this id, which has a 2d camera. (rule `inset-box`)
       */
      panel: Id;
      /**
       * The box is displayed in this color, and in the foreground of the theme by default.
       */
      color?: Color;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The width of the line is given in CSS pixels, and it is 1 by default.
       */
      width?: number;
      /**
       * The line is dashed with dashes of on and gaps of off CSS pixels, given as [on, off].
       *
       * @minItems 2
       * @maxItems 2
       */
      dash?: [number, number];
      /**
       * On the screen, the box is at least this many CSS pixels wide and tall, and 8 by default.
       */
      min_size?: number;
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
    }
  | {
      /**
       * The kind is "body".
       */
      kind: 'body';
      /**
       * The body with this id is displayed.
       */
      body: Id;
      /**
       * With a trail, the path of the body over the trail of the reference trajectory, or over its own trajectory, is displayed as well. (rule `body-layer`)
       */
      trail?: Trail;
      /**
       * With "clock", every origin at a body with a trajectory on the path of the trail of a body with a trajectory is taken at the clock value, and the other transforms are taken at each vertex. It is "vertex" by default. (rule `trail-origins`)
       */
      trail_origins?: 'vertex' | 'clock';
      /**
       * The diameter of the body, or the width of its image, is given in CSS pixels, and it is 8 by default. A dot smaller than 1 px is not displayed.
       */
      size?: number;
      /**
       * With true_size, the body is displayed at its radius, as its sphere under a 3d camera and as its portrait under a 2d camera. It is false by default. (rule `true-size`)
       */
      true_size?: boolean;
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
    }
  | {
      /**
       * The kind is "axes".
       */
      kind: 'axes';
      /**
       * With "full", both directions of each axis are displayed across the panel, with "positive" only the positive half-axes, and with "box" a box around the plot under a 2d camera. The default is "full" under a 2d camera and "positive" under a 3d camera.
       */
      span?: 'positive' | 'full' | 'box';
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
      /**
       * The axes of the plane that carry tick numbers in a box, "x" and "y", are listed here. Both are listed by default.
       */
      ticks?: ('x' | 'y')[];
      /**
       * The height of the tick numbers of a box is given in CSS pixels, and it is 12 by default.
       */
      size?: number;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The two texts given here replace the titles of the axes of the frame, e.g. with a subscript.
       *
       * @minItems 2
       * @maxItems 2
       */
      titles?: [Text, Text];
    }
  | {
      /**
       * The kind is "grid".
       */
      kind: 'grid';
      /**
       * With true, the lines are numbered under a 2d camera. The default is true under a 2d camera and false under a 3d camera.
       */
      labels?: boolean;
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
    }
  | {
      /**
       * The kind is "label".
       */
      kind: 'label';
      /**
       * The text is a string or a list of parts, read in the panel of the layer. (rule `timeline-parts`)
       */
      text: Text;
      /**
       * The anchor is a point, a member, or a fixed place on the screen. (rule `label`)
       */
      at: Anchor;
      /**
       * The text is displayed [dx, dy] CSS pixels from the anchor, with dy pointing down the screen. Each is a number or keyframed, and the default is [0, 0].
       *
       * @minItems 2
       * @maxItems 2
       */
      offset?: [number | Keyframed, number | Keyframed];
      /**
       * The text is aligned along the line at its "start", the default, its "center", or its "end".
       */
      align?: 'start' | 'center' | 'end';
      /**
       * The text is aligned vertically at the "top", "middle", or "bottom" of its box, or at the "alphabetic" baseline of its last line. The default is "middle".
       */
      baseline?: 'top' | 'middle' | 'bottom' | 'alphabetic';
      /**
       * The height of the text is given in CSS pixels, and it is 13 by default.
       */
      size?: number;
      /**
       * The text is displayed in this color, and in the foreground of the theme by default.
       */
      color?: Color;
      /**
       * The weight of the font is "light", "normal", the default, or "bold".
       */
      weight?: 'light' | 'normal' | 'bold';
      /**
       * The spacing of lines is given as in matplotlib, and it is 1.2 by default.
       */
      linespacing?: number;
      /**
       * The text is displayed on a rectangle with this fill and edge.
       */
      box?: Box;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * A text that would be wider than this length, in the unit of the display frame, is written smaller so that it is as wide, with its offset scaled alike. The anchor is then not a fixed place on the screen. (rule `label`)
       */
      max_width?: number;
      /**
       * With a leader, a line is displayed from the anchor toward the text. True gives the default line.
       */
      leader?:
        | boolean
        | {
            /**
             * The leader is displayed in this color, and in the color of the text by default.
             */
            color?: Color;
            /**
             * The width of the leader is given in CSS pixels, and it is 1 by default.
             */
            width?: number;
          };
      /**
       * With a layer clock, the fractions along are computed by a channel of the layer's own. (rule `layer-clock`)
       */
      clock?: LayerClock;
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
    }
  | {
      /**
       * The kind is "points".
       */
      kind: 'points';
      /**
       * The trajectories are taken from the set that this query resolves to. (rule `set-query`)
       */
      sets: SetQuery;
      /**
       * The members of the set that are displayed are selected here. (rule `members`)
       */
      members: MemberRef;
      /**
       * The samples are displayed with this marker, 4 CSS pixels wide in the foreground of the theme by default.
       */
      marker?: PointsMarker;
      /**
       * With "none", the default, every sample is displayed. With "grow", the samples appear one after another as the clock passes them. (rule `points`)
       */
      reveal?: 'none' | 'grow';
      /**
       * In mode epoch, "clamp", the default, keeps a member at its first sample before it starts, and "hidden" hides it. (rule `before-after`)
       */
      before?: 'clamp' | 'hidden';
      /**
       * In mode epoch, "clamp", the default, keeps a member at its last sample after it ends, and "hidden" hides it. (rule `before-after`)
       */
      after?: 'clamp' | 'hidden';
      /**
       * With a layer clock, the fractions along are computed by a channel of the layer's own. (rule `layer-clock`)
       */
      clock?: LayerClock;
      /**
       * With false, the layer is displayed but left out of the camera fit. The default is true.
       */
      fit?: boolean;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
    }
  | {
      /**
       * The kind is "morph".
       */
      kind: 'morph';
      /**
       * The homotopy is the conformal rolling-ribbon homotopy "conformal_exp", which needs a period, or the linear homotopy to the truncated Riemann zeta function "zeta", which needs terms. (rule `morph`)
       */
      map: 'conformal_exp' | 'zeta';
      /**
       * The normalized morph parameter in [0, 1], given as a number or keyframes. (rule `morph`)
       */
      alpha: Opacity;
      /**
       * The sampling period T > 0 of the map "conformal_exp" is given as a positive number or by an input of kind number. (rule `morph`)
       */
      period?: number | InputRef;
      /**
       * The number of terms of the sum that gives the map "zeta" is an integer from 1 to 400. (rule `morph`)
       */
      terms?: number;
      /**
       * The lines and regions deformed by the homotopy.
       */
      items: MorphItem[];
      /**
       * The opacity of the whole layer is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
    }
  | {
      /**
       * The kind is "surface".
       */
      kind: 'surface';
      /**
       * The height field is given by a stored grid or a rational transform. (rule `surface`)
       */
      source: SurfaceSource;
      /**
       * The height scale is "linear", "log", or an input of kind choice with those values.
       */
      scale?: ('linear' | 'log') | InputRef;
      /**
       * The smooth ceiling clamp applied to the height field. (rule `surface`)
       */
      clamp?: SurfaceClamp;
      /**
       * A positive factor multiplying the clamped surface height, 1 by default.
       */
      height_scale?: number;
      /**
       * The colormap of the height ramp is "cividis" by default.
       */
      colormap?: Colormap;
      /**
       * The height interval [lo, hi] mapped onto the colormap, where lo > hi reverses the ramp.
       *
       * @minItems 2
       * @maxItems 2
       */
      color_range?: [number, number];
      /**
       * The coordinate grid grooves displayed on the surface.
       */
      grooves?: SurfaceGrooves;
      /**
       * The causal region of convergence shading on the floor plane.
       */
      roc?: SurfaceRoc;
      /**
       * The continuous and discrete Fourier slices displayed on the surface.
       */
      slices?: SurfaceSlices;
      /**
       * The live pole and zero markers displayed on the floor plane.
       */
      markers?: SurfaceMarkers;
      /**
       * A growth factor in [0, 1], or keyframed, multiplying the height.
       */
      grow?: Opacity;
      /**
       * The opacity of the surface is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
    }
  | {
      /**
       * The kind is "stars".
       */
      kind: 'stars';
      /**
       * The name of a 2D float32 or float64 array of shape (n, 5) in data.tyd, with one star in each row, as its direction, its visual magnitude V, and its color index B-V.
       */
      array: Name;
      /**
       * The id of the frame in which the directions of the stars are given.
       */
      frame: Id;
      /**
       * The opacity of the stars is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The layer is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
    };
/**
 * A name of a channel, a parameter, an attribute, or an array of the data container is a nonempty string.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "name".
 */
export type Name = string;
/**
 * A text is a label or a list of parts. A newline character starts a new line.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "text".
 */
export type Text = Label | TextPart[];
/**
 * A part of a text is a label, a value, a subscript, or a superscript. (rule `timeline-parts`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "textPart".
 */
export type TextPart =
  | Label
  | {
      /**
       * The value of the input with this id is shown.
       */
      input: Id;
      /**
       * The number is shown to this many significant digits, from 1 to 17. Without it, an integer is shown as it is and any other number to six significant digits.
       */
      digits?: number;
      /**
       * The number is shown with this many digits after the decimal point, from 0 to 17, in place of digits.
       */
      decimals?: number;
      /**
       * With true, the thousands of the integer part are separated by commas. The default is false.
       */
      grouping?: boolean;
      /**
       * The number is multiplied by this factor before it is shown, and 1 by default.
       */
      factor?: number;
      /**
       * This offset is added after the factor, and it is 0 by default.
       */
      offset?: number;
      /**
       * The number is padded with spaces on the left to this many characters, and 0 by default.
       */
      width?: number;
      /**
       * The number is shown as the calendar date that many days after an epoch. (rule `date`)
       */
      date?: CalendarDate;
    }
  | {
      /**
       * The value of the parameter with this name is shown, and the name @index is accepted.
       */
      parameter: Name;
      /**
       * The number is shown to this many significant digits, from 1 to 17. Without it, an integer is shown as it is and any other number to six significant digits.
       */
      digits?: number;
      /**
       * The number is shown with this many digits after the decimal point, from 0 to 17, in place of digits.
       */
      decimals?: number;
      /**
       * With true, the thousands of the integer part are separated by commas. The default is false.
       */
      grouping?: boolean;
      /**
       * The number is multiplied by this factor before it is shown, and 1 by default.
       */
      factor?: number;
      /**
       * This offset is added after the factor, and it is 0 by default.
       */
      offset?: number;
      /**
       * The number is padded with spaces on the left to this many characters, and 0 by default.
       */
      width?: number;
      /**
       * The number is shown as the calendar date that many days after an epoch. (rule `date`)
       */
      date?: CalendarDate;
    }
  | {
      /**
       * The value of the attribute with this name is shown.
       */
      attr: Name;
      /**
       * The number is shown to this many significant digits, from 1 to 17. Without it, an integer is shown as it is and any other number to six significant digits.
       */
      digits?: number;
      /**
       * The number is shown with this many digits after the decimal point, from 0 to 17, in place of digits.
       */
      decimals?: number;
      /**
       * With true, the thousands of the integer part are separated by commas. The default is false.
       */
      grouping?: boolean;
      /**
       * The number is multiplied by this factor before it is shown, and 1 by default.
       */
      factor?: number;
      /**
       * This offset is added after the factor, and it is 0 by default.
       */
      offset?: number;
      /**
       * The number is padded with spaces on the left to this many characters, and 0 by default.
       */
      width?: number;
      /**
       * The number is shown as the calendar date that many days after an epoch. (rule `date`)
       */
      date?: CalendarDate;
    }
  | {
      /**
       * The value of the channel with this name is shown. The channel @index is not allowed. (rule `index-channel`)
       */
      channel: Name;
      /**
       * The number is shown to this many significant digits, from 1 to 17. Without it, an integer is shown as it is and any other number to six significant digits.
       */
      digits?: number;
      /**
       * The number is shown with this many digits after the decimal point, from 0 to 17, in place of digits.
       */
      decimals?: number;
      /**
       * With true, the thousands of the integer part are separated by commas. The default is false.
       */
      grouping?: boolean;
      /**
       * The number is multiplied by this factor before it is shown, and 1 by default.
       */
      factor?: number;
      /**
       * This offset is added after the factor, and it is 0 by default.
       */
      offset?: number;
      /**
       * The number is padded with spaces on the left to this many characters, and 0 by default.
       */
      width?: number;
      /**
       * The number is shown as the calendar date that many days after an epoch. (rule `date`)
       */
      date?: CalendarDate;
    }
  | {
      /**
       * The value is the "frame_index", the "frame_count", the shared "value" of the clock channel, or the "time" of the timeline in seconds. (rule `timeline-parts`)
       */
      clock: 'frame_index' | 'frame_count' | 'value' | 'time';
      /**
       * The number is shown to this many significant digits, from 1 to 17. Without it, an integer is shown as it is and any other number to six significant digits.
       */
      digits?: number;
      /**
       * The number is shown with this many digits after the decimal point, from 0 to 17, in place of digits.
       */
      decimals?: number;
      /**
       * With true, the thousands of the integer part are separated by commas. The default is false.
       */
      grouping?: boolean;
      /**
       * The number is multiplied by this factor before it is shown, and 1 by default.
       */
      factor?: number;
      /**
       * This offset is added after the factor, and it is 0 by default.
       */
      offset?: number;
      /**
       * The number is padded with spaces on the left to this many characters, and 0 by default.
       */
      width?: number;
      /**
       * The number is shown as the calendar date that many days after an epoch. (rule `date`)
       */
      date?: CalendarDate;
    }
  | {
      /**
       * The value shown is given by these keyframes.
       */
      keyframes: Keyframes;
      /**
       * The number is shown to this many significant digits, from 1 to 17. Without it, an integer is shown as it is and any other number to six significant digits.
       */
      digits?: number;
      /**
       * The number is shown with this many digits after the decimal point, from 0 to 17, in place of digits.
       */
      decimals?: number;
      /**
       * With true, the thousands of the integer part are separated by commas. The default is false.
       */
      grouping?: boolean;
      /**
       * The number is multiplied by this factor before it is shown, and 1 by default.
       */
      factor?: number;
      /**
       * This offset is added after the factor, and it is 0 by default.
       */
      offset?: number;
      /**
       * The number is padded with spaces on the left to this many characters, and 0 by default.
       */
      width?: number;
      /**
       * The number is shown as the calendar date that many days after an epoch. (rule `date`)
       */
      date?: CalendarDate;
    }
  | {
      /**
       * The pairs [t, text] are given with nondecreasing times t in seconds of the timeline.
       */
      timed_text: [number | string, number | string][];
    }
  | {
      /**
       * This text is set as a subscript at 0.7 times the size, and as plain text in a readout.
       */
      sub: string;
    }
  | {
      /**
       * This text is set as a superscript at 0.7 times the size, and as plain text in a readout.
       */
      sup: string;
    }
  | {
      /**
       * The poles input and sampling period used to compute the causal ROC status.
       */
      roc_status: {
        /**
         * The points_2d input with the s-plane poles.
         */
        poles: InputRef;
        /**
         * The sampling period T > 0 as a number or an input of kind number, 1 by default.
         */
        period?: number | InputRef;
      };
    };
/**
 * One line or filled rectangle deformed by a morph layer. (rule `morph`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "morphItem".
 */
export type MorphItem =
  | {
      /**
       * The kind is "line".
       */
      kind: 'line';
      /**
       * The start point [u, v] in the base s-plane.
       *
       * @minItems 2
       * @maxItems 2
       */
      from: [MorphCoord, MorphCoord];
      /**
       * The end point [u, v] in the base s-plane.
       *
       * @minItems 2
       * @maxItems 2
       */
      to: [MorphCoord, MorphCoord];
      /**
       * The number of sample points along the line, at least 2, 64 by default.
       */
      samples?: number;
      /**
       * The stroke color of the line.
       */
      color?: Color;
      /**
       * The stroke width in CSS pixels, 2 by default.
       */
      width?: number;
      /**
       * The opacity of the line in [0, 1], or keyframed, 1 by default.
       */
      opacity?: Opacity;
      /**
       * The revealed fraction along the line from 0 to 1, or keyframed, 1 by default.
       */
      reveal?: Opacity;
      /**
       * The dash pattern [on, off] in CSS pixels.
       *
       * @minItems 2
       * @maxItems 2
       */
      dash?: [number, number];
      /**
       * The item is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
    }
  | {
      /**
       * The kind is "region".
       */
      kind: 'region';
      /**
       * The horizontal interval [u_0, u_1] in the base s-plane.
       *
       * @minItems 2
       * @maxItems 2
       */
      u: [MorphCoord, MorphCoord];
      /**
       * The vertical interval [v_0, v_1] in the base s-plane.
       *
       * @minItems 2
       * @maxItems 2
       */
      v: [MorphCoord, MorphCoord];
      /**
       * The grid subdivisions [nu, nv] along u and v, [24, 24] by default.
       *
       * @minItems 2
       * @maxItems 2
       */
      samples?: [number, number];
      /**
       * The fill color of the region.
       */
      color?: Color;
      /**
       * The opacity of the region in [0, 1], or keyframed, 1 by default.
       */
      opacity?: Opacity;
      /**
       * The radial spread fraction from 0 to 1, or keyframed, 1 by default.
       */
      reveal?: Opacity;
      /**
       * The [u, v] point source in the base s-plane from which the region spreads as an expanding disk, and the region center by default.
       *
       * @minItems 2
       * @maxItems 2
       */
      reveal_origin?: [MorphCoord, MorphCoord];
      /**
       * The item is omitted while the toggle that this refers to is false. (rule `visible`)
       */
      visible?: InputRef;
    };
/**
 * A coordinate in a morph item is a finite number or a multiple k of the Nyquist frequency pi / T. (rule `morph`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "morphCoord".
 */
export type MorphCoord =
  | number
  | {
      /**
       * The multiplier of pi / T.
       */
      nyquist: number;
    };
/**
 * A fixed color is a named color or a color code.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "color".
 */
export type Color = ColorName | ColorCode;
/**
 * A named color is one of the list of the runtime. `text` is the foreground of the theme, `gray` is for context, `stable`, `unstable`, and `center` are for directions and manifolds, `error` is for a message of an error, and each body has a color under its name. A scene with a named color has `colors.names` in `requires`.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "colorName".
 */
export type ColorName =
  | 'text'
  | 'gray'
  | 'stable'
  | 'unstable'
  | 'center'
  | 'error'
  | 'sun'
  | 'mercury'
  | 'venus'
  | 'earth'
  | 'moon'
  | 'mars'
  | 'phobos'
  | 'deimos'
  | 'ceres'
  | 'jupiter'
  | 'io'
  | 'europa'
  | 'ganymede'
  | 'callisto'
  | 'saturn'
  | 'enceladus'
  | 'titan'
  | 'uranus'
  | 'titania'
  | 'oberon'
  | 'neptune'
  | 'triton'
  | 'pluto'
  | 'charon'
  | 'halley';
/**
 * A color code is written #rrggbb, with two hexadecimal digits each for red, green, and blue.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "colorCode".
 */
export type ColorCode = string;
/**
 * A colormap is a name, or a list of at least two colors, which lie at equal steps from 0 for the first color to 1 for the last, and between which red, green, and blue are each interpolated linearly.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "colormap".
 */
export type Colormap = ColormapName | [Color, Color, ...Color[]];
/**
 * A colormap is named after its matplotlib equivalent, except for acton and batlow, which are maps of the Scientific colour maps of Fabio Crameri.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "colormapName".
 */
export type ColormapName =
  'viridis' | 'plasma' | 'magma' | 'cividis' | 'blues' | 'reds' | 'turbo' | 'acton' | 'batlow';
/**
 * A control is a widget on the page that sets an input or drives the clock. (rule `control`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "control".
 */
export type Control =
  | {
      /**
       * The kind is "slider".
       */
      kind: 'slider';
      /**
       * The slider sets the input of kind parameter or number with this id.
       */
      input: Id;
      /**
       * This name is shown beside the slider.
       */
      label: Label;
      /**
       * For a parameter input, the slider stops at the distinct values of the parameter over the sets that this query matches.
       */
      domain?: SetQuery;
      /**
       * The timeline interval [t_0, t_1] in seconds during which the control is visible.
       *
       * @minItems 2
       * @maxItems 2
       */
      show_range?: [number, number];
    }
  | {
      /**
       * The kind is "tabs" or "toggle".
       */
      kind: 'tabs' | 'toggle';
      /**
       * The control sets the input with this id.
       */
      input: Id;
      /**
       * This name is shown beside the control.
       */
      label: Label;
      /**
       * An optional color displayed beside a toggle control.
       */
      color?: Color;
      /**
       * The timeline interval [t_0, t_1] in seconds during which the control is visible.
       *
       * @minItems 2
       * @maxItems 2
       */
      show_range?: [number, number];
    }
  | {
      /**
       * The kind is "points_2d".
       */
      kind: 'points_2d';
      /**
       * The primary points_2d input id, with the poles.
       */
      input: Id;
      /**
       * The title shown on the 2D picker pad.
       */
      label: Label;
      /**
       * The optional points_2d input id with the zeros.
       */
      secondary_input?: Id;
      /**
       * The optional number input id with the scalar gain.
       */
      gain_input?: Id;
      /**
       * The optional number input id with the sampling period T for live z-plane mapping.
       */
      period_input?: Id;
      /**
       * The optional choice input id synchronized with named presets.
       */
      preset_input?: Id;
      /**
       * Whether conjugate-pair locking starts enabled, true by default.
       */
      conjugate_lock?: boolean;
      /**
       * The named presets synchronized with preset_input.
       */
      presets?: Points2DPreset[];
      /**
       * The optional toggle input id showing the compact f(t) and f(kT) time-domain strip.
       */
      show_time_domain?: Id;
      /**
       * The timeline interval [t_0, t_1] in seconds during which the control is visible.
       *
       * @minItems 2
       * @maxItems 2
       */
      show_range?: [number, number];
    }
  | {
      /**
       * The kind is "action".
       */
      kind: 'action';
      /**
       * The button text.
       */
      label: Label;
      /**
       * The start time in seconds or step id to seek to.
       */
      from: number | string;
      /**
       * The target time in seconds or step id to play to.
       */
      to: number | string;
      /**
       * The timeline interval [t_0, t_1] in seconds during which the control is visible.
       *
       * @minItems 2
       * @maxItems 2
       */
      show_range?: [number, number];
    }
  | {
      /**
       * The kind is "views".
       */
      kind: 'views';
      /**
       * The name of the group of buttons is given to a screen reader and not printed.
       */
      label: Label;
      /**
       * The views are listed in the order of their buttons, and the first is the home view.
       *
       * @minItems 2
       */
      views: [View, View, ...View[]];
    }
  | {
      /**
       * The kind is "playback".
       */
      kind: 'playback';
    };
/**
 * An overlay is a text or a legend displayed over the whole panel area.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "overlay".
 */
export type Overlay =
  | {
      /**
       * The kind is "text".
       */
      kind: 'text';
      /**
       * The text is a string or a list of parts. (rule `timeline-parts`)
       */
      text: Text;
      /**
       * The text is placed at [fx, fy], the fractions of the width and the height of the panel area.
       *
       * @minItems 2
       * @maxItems 2
       */
      at: [number, number];
      /**
       * The text is aligned along the line at its "start", the default, its "center", or its "end".
       */
      align?: 'start' | 'center' | 'end';
      /**
       * The text is aligned vertically at the "top", "middle", or "bottom" of its box, or at the "alphabetic" baseline of its last line. The default is "middle".
       */
      baseline?: 'top' | 'middle' | 'bottom' | 'alphabetic';
      /**
       * The height of the text is given in CSS pixels, and it is 13 by default.
       */
      size?: number;
      /**
       * The text is displayed in this color, and in the foreground of the theme by default.
       */
      color?: Color;
      /**
       * The weight of the font is "light", "normal", the default, or "bold".
       */
      weight?: 'light' | 'normal' | 'bold';
      /**
       * The spacing of lines is given as in matplotlib, and it is 1.2 by default.
       */
      linespacing?: number;
      /**
       * The text is displayed on a rectangle with this fill and edge.
       */
      box?: Box;
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
    }
  | {
      /**
       * The kind is "legend".
       */
      kind: 'legend';
      /**
       * The legend is placed at [fx, fy], the fractions of the width and the height of the panel area.
       *
       * @minItems 2
       * @maxItems 2
       */
      at: [number, number];
      /**
       * The entries fill the columns from the top down.
       */
      entries: {
        /**
         * The label is a static text.
         */
        label: StaticText;
        /**
         * The entry is displayed as a short line.
         */
        line?: {
          /**
           * The line is displayed in this color.
           */
          color?: Color;
          /**
           * The width of the line is given in CSS pixels, and it is 2 by default.
           */
          width?: number;
          /**
           * The line is dashed with dashes of on and gaps of off CSS pixels, given as [on, off].
           *
           * @minItems 2
           * @maxItems 2
           */
          dash?: [number, number];
          /**
           * The opacity of the line is in [0, 1], and it is 1 by default.
           */
          opacity?: number;
        };
        /**
         * The entry is displayed as this marker.
         */
        marker?: Marker;
        /**
         * The entry is displayed as short lines side by side in these colors, e.g. one per member of a family.
         *
         * @minItems 1
         */
        colors?: [Color, ...Color[]];
        /**
         * The entry is displayed as a bar of this colormap, e.g. for a family whose members are colored by a parameter.
         */
        colormap?: Colormap;
        /**
         * The entry is the hide/show button of this shared input of kind toggle, and it is shown as hidden while the toggle is false. (rule `legend`)
         */
        toggle?: Id;
      }[];
      /**
       * The number of entries per row is all of them by default.
       */
      columns?: number;
      /**
       * The height of the text is given in CSS pixels, and it is 13 by default.
       */
      size?: number;
      /**
       * The text is displayed in this color, and in the foreground of the theme by default.
       */
      color?: Color;
      /**
       * The legend is aligned at its "start", "center", the default, or "end".
       */
      align?: 'start' | 'center' | 'end';
      /**
       * The legend is aligned vertically at its "top", the default, "middle", or "bottom", or at the "alphabetic" baseline.
       */
      baseline?: 'top' | 'middle' | 'bottom' | 'alphabetic';
      /**
       * The opacity is in [0, 1], or keyframed, and 1 by default.
       */
      opacity?: Opacity;
      /**
       * The length of the line of an entry is given in units of the size, and it is 2 by default.
       */
      handle_length?: number;
      /**
       * The gap between the line and the label is given in units of the size, and it is 0.8 by default.
       */
      handle_pad?: number;
      /**
       * The gap between columns is given in units of the size, and it is 2 by default.
       */
      column_spacing?: number;
    };
/**
 * A constant scalar is a number or an attribute, and it does not change along a trajectory. (rule `context-number`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "constantScalar".
 */
export type ConstantScalar = number | Attr;
/**
 * A point is given by three scalars, its coordinates x, y, and z.
 *
 * @minItems 3
 * @maxItems 3
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "point".
 */
export type Point = [ConstantScalar, ConstantScalar, ConstantScalar];
/**
 * The value of the channel between samples is "linear", the default, or "hold", which keeps the value of the earlier sample. Only a channel part of a text reads it. (rule `timeline-parts`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "channelInterp".
 */
export type ChannelInterp = 'linear' | 'hold';
/**
 * The unit of the channel, e.g. "TU", is appended to the title of a colorbar over the channel.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "channelUnit".
 */
export type ChannelUnit = Label;
/**
 * A list of [x, y] pairs of finite numbers for an input of kind points_2d. (rule `points-2d`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "points2DValue".
 */
export type Points2DValue = [number, number][];
/**
 * A string is given as it is or read from an input of kind choice.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "stringValue".
 */
export type StringValue = string | InputRef;
/**
 * A set query is the way a scene refers to a trajectory set, by its id or by its tags. (rule `set-query`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "setQuery".
 */
export type SetQuery =
  | {
      /**
       * The query matches the trajectory set with this id.
       */
      set: Id;
    }
  | {
      /**
       * The query matches every trajectory set whose tags contain all the given pairs. A value may be read from an input of kind choice.
       */
      tags: {
        [k: string]: StringValue | undefined;
      };
    };
/**
 * A member reference says which trajectories of a set are displayed: "all", one by index, an evenly spaced selection, or the one that an input of kind parameter selects. (rule `members`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "memberRef".
 */
export type MemberRef =
  | 'all'
  | {
      /**
       * The trajectory with this number, counted from 0, is selected. A number at or past the count of trajectories is an error. (rule `members`)
       */
      index: number;
    }
  | {
      /**
       * About this many trajectories are selected, and every trajectory when it is at least the count. (rule `members`)
       */
      evenly_spaced: number;
    }
  | InputRef;
/**
 * A color is a fixed color, a colormap over a parameter or a channel, or a color by thresholds of a channel.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "colorSpec".
 */
export type ColorSpec =
  | Color
  | ColorByParameter
  | {
      /**
       * The colormap is taken over the channel with this name, which the set of the layer carries.
       */
      channel: Name;
      /**
       * The colormap is given, or it is picked by an input of kind choice.
       */
      colormap: Colormap | ColormapByChoice;
      /**
       * This interval of values is mapped onto the colormap. It is the extent of the values over the set by default.
       *
       * @minItems 2
       * @maxItems 2
       */
      range?: [number, number];
      /**
       * The part [a, b] of the colormap onto which the range is mapped lies within [0, 1], and it is [0, 1] by default. With a > b, the colormap is read in reverse.
       *
       * @minItems 2
       * @maxItems 2
       */
      truncate?: [number, number];
    }
  | {
      /**
       * The thresholds apply to the channel with this name, which the set of the layer carries.
       */
      channel: Name;
      /**
       * The thresholds are given in increasing order.
       *
       * @minItems 1
       */
      thresholds: [number, ...number[]];
      /**
       * The colors are given one more than the thresholds.
       *
       * @minItems 2
       */
      colors: [Color, Color, ...Color[]];
    };
/**
 * The height field source of a surface layer. (rule `surface`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "surfaceSource".
 */
export type SurfaceSource =
  | {
      /**
       * The kind is "grid".
       */
      kind: 'grid';
      /**
       * The name of a 2D float32 or float64 array of shape (ny, nx) in data.tyd.
       */
      array: Name;
      /**
       * The domain [x_0, x_1] along the x axis.
       *
       * @minItems 2
       * @maxItems 2
       */
      x: [number, number];
      /**
       * The domain [y_0, y_1] along the y axis.
       *
       * @minItems 2
       * @maxItems 2
       */
      y: [number, number];
    }
  | {
      /**
       * The kind is "rational_s".
       */
      kind: 'rational_s';
      /**
       * The points_2d input with 1 to 6 s-plane poles.
       */
      poles: InputRef;
      /**
       * The optional points_2d input with 0 to 5 s-plane zeros.
       */
      zeros?: InputRef;
      /**
       * The scalar gain, given as a finite number or an input of kind number, 1 by default.
       */
      gain?: number | InputRef;
      /**
       * The sampling period T > 0 used for ROC and discrete Fourier stem spacing, 1 by default.
       */
      period?: number | InputRef;
      /**
       * The domain [x_0, x_1] along the real axis.
       *
       * @minItems 2
       * @maxItems 2
       */
      x: [number, number];
      /**
       * The domain [y_0, y_1] along the imaginary axis.
       *
       * @minItems 2
       * @maxItems 2
       */
      y: [number, number];
      /**
       * The evaluation grid sample counts [nx, ny], [64, 64] by default.
       *
       * @minItems 2
       * @maxItems 2
       */
      resolution?: [number, number];
    }
  | {
      /**
       * The kind is "rational_z".
       */
      kind: 'rational_z';
      /**
       * The points_2d input with 1 to 6 s-plane poles.
       */
      poles: InputRef;
      /**
       * The optional points_2d input with 0 to 5 s-plane zeros.
       */
      zeros?: InputRef;
      /**
       * The scalar gain, given as a finite number or an input of kind number, 1 by default.
       */
      gain?: number | InputRef;
      /**
       * The sampling period T > 0, given as a positive number or an input of kind number.
       */
      period: number | InputRef;
      /**
       * The domain [x_0, x_1] along Re(z).
       *
       * @minItems 2
       * @maxItems 2
       */
      x: [number, number];
      /**
       * The domain [y_0, y_1] along Im(z).
       *
       * @minItems 2
       * @maxItems 2
       */
      y: [number, number];
      /**
       * The evaluation grid sample counts [nx, ny], [64, 64] by default.
       *
       * @minItems 2
       * @maxItems 2
       */
      resolution?: [number, number];
    };
/**
 * The camera is the way a panel shows its display frame, as a flat picture of one plane or as a three-dimensional picture.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "camera".
 */
export type Camera =
  | {
      /**
       * The kind is "2d".
       */
      kind: '2d';
      /**
       * The picture shows the plane "xy", the default, "xz", or "yz". (rule `panel`)
       */
      plane?: 'xy' | 'xz' | 'yz';
      /**
       * With "equal", the default, one unit is as long across the panel as up it. With "free", the two axes are scaled separately.
       */
      aspect?: 'equal' | 'free';
      /**
       * The window that the panel shows is given by camera keyframes over the timeline. (rule `camera-keyframes`)
       *
       * @minItems 1
       */
      keyframes?: [
        {
          /**
           * The time of the keyframe is given in seconds of the timeline.
           */
          at: number;
          /**
           * The extent of the window along the first axis of the plane is given in units of the display frame.
           */
          width: number;
          /**
           * The extent of the window along the second axis is given only under "aspect": "free", and the aspect ratio of the panel gives it otherwise.
           */
          height?: number;
          /**
           * The center of the window is given by two coordinates along the axes of the plane.
           *
           * @minItems 2
           * @maxItems 2
           */
          center?: [number, number];
          /**
           * The center follows the mean of the moving points of these targets, plus the offset. (rule `camera-keyframes`)
           *
           * @minItems 1
           */
          follow?: [
            {
              /**
               * The target is a member of the trajectories layer at this index of the layers of the panel.
               */
              layer: number;
              /**
               * The target is the member with this number in the set of the layer.
               */
              member: number;
            },
            ...{
              /**
               * The target is a member of the trajectories layer at this index of the layers of the panel.
               */
              layer: number;
              /**
               * The target is the member with this number in the set of the layer.
               */
              member: number;
            }[]
          ];
          /**
           * This offset is added to the center of a follow keyframe, and it is [0, 0] by default.
           *
           * @minItems 2
           * @maxItems 2
           */
          offset?: [number, number];
          /**
           * The window travels to this keyframe from the one before by this ease, and linearly by default. (rule `ease`)
           */
          ease?: Ease;
        },
        ...{
          /**
           * The time of the keyframe is given in seconds of the timeline.
           */
          at: number;
          /**
           * The extent of the window along the first axis of the plane is given in units of the display frame.
           */
          width: number;
          /**
           * The extent of the window along the second axis is given only under "aspect": "free", and the aspect ratio of the panel gives it otherwise.
           */
          height?: number;
          /**
           * The center of the window is given by two coordinates along the axes of the plane.
           *
           * @minItems 2
           * @maxItems 2
           */
          center?: [number, number];
          /**
           * The center follows the mean of the moving points of these targets, plus the offset. (rule `camera-keyframes`)
           *
           * @minItems 1
           */
          follow?: [
            {
              /**
               * The target is a member of the trajectories layer at this index of the layers of the panel.
               */
              layer: number;
              /**
               * The target is the member with this number in the set of the layer.
               */
              member: number;
            },
            ...{
              /**
               * The target is a member of the trajectories layer at this index of the layers of the panel.
               */
              layer: number;
              /**
               * The target is the member with this number in the set of the layer.
               */
              member: number;
            }[]
          ];
          /**
           * This offset is added to the center of a follow keyframe, and it is [0, 0] by default.
           *
           * @minItems 2
           * @maxItems 2
           */
          offset?: [number, number];
          /**
           * The window travels to this keyframe from the one before by this ease, and linearly by default. (rule `ease`)
           */
          ease?: Ease;
        }[]
      ];
    }
  | {
      /**
       * The kind is "3d".
       */
      kind: '3d';
      /**
       * With "perspective", the default, far objects look smaller. With "orthographic", parallel lines stay parallel.
       */
      projection?: 'orthographic' | 'perspective';
      /**
       * The axis of the display frame that points up the screen is "x", "y", or "z", the default.
       */
      up?: 'x' | 'y' | 'z';
      /**
       * Every position is multiplied by these three positive factors along x, y, and z, which are 1 by default.
       *
       * @minItems 3
       * @maxItems 3
       */
      stretch?: [number, number, number];
      /**
       * The camera is turned about its up axis by this many degrees over each loop, and by 0 by default.
       */
      auto_rotate?: number;
      /**
       * The view that the panel shows is given by camera keyframes over the timeline. (rule `camera-keyframes-3d`)
       *
       * @minItems 1
       */
      keyframes?: [
        (
          | {
              [k: string]: unknown | undefined;
            }
          | {
              [k: string]: unknown | undefined;
            }
        ) & {
          /**
           * The time of the keyframe is given in seconds of the timeline.
           */
          at: number;
          /**
           * The camera looks at this point of the display frame, or, with a follow target, at the target plus these three offsets.
           *
           * @minItems 3
           * @maxItems 3
           */
          center?: [number, number, number];
          /**
           * The camera looks at this target at every time. Toward or away from a keyframe with a target, the center moves in proportion to the width, so that a point of the picture stays in place. With the ease "through", the center passes the keyframe without a stop instead. (rule `camera-keyframes-3d`)
           */
          follow?:
            | {
                /**
                 * The target is the body with this id.
                 */
                body: Id;
              }
            | {
                /**
                 * The layer is given by its index in the panel, and it is a trajectories layer.
                 */
                layer: number;
                /**
                 * The target is the present point of the member with this index.
                 */
                member: number;
              };
          /**
           * The extent across the panel of the plane through the center that faces the camera is given in units of the display frame after the stretch.
           */
          width: number;
          /**
           * The camera stands at this angle in degrees about its up axis, from the first of the two other axes toward the second.
           */
          azimuth: number;
          /**
           * The camera stands at this angle in degrees above the plane normal to its up axis, and looks down the up axis at 90.
           */
          elevation: number;
          /**
           * The view is at least this high, in the units of the width, so that it is widened on a panel whose shape would cut it.
           */
          height?: number;
          /**
           * The stretch along the up axis is multiplied by this factor, which is 1 by default. At 0 the content is flat. (rule `camera-keyframes-3d`)
           */
          stretch?: number;
          /**
           * On a panel higher than wide, these values take the place of the values of the keyframe.
           */
          portrait?: {
            /**
             * The camera looks at this point of the display frame, or, with a follow target, at the target plus these three offsets.
             *
             * @minItems 3
             * @maxItems 3
             */
            center?: [number, number, number];
            /**
             * The extent across the panel of the plane through the center that faces the camera is given in units of the display frame after the stretch.
             */
            width?: number;
            /**
             * The camera stands at this angle in degrees about its up axis, from the first of the two other axes toward the second.
             */
            azimuth?: number;
            /**
             * The camera stands at this angle in degrees above the plane normal to its up axis, and looks down the up axis at 90.
             */
            elevation?: number;
            /**
             * The view is at least this high, in the units of the width, so that it is widened on a panel whose shape would cut it.
             */
            height?: number;
          };
          /**
           * The view travels to this keyframe from the one before by this ease, and linearly by default. (rule `ease`)
           */
          ease?: Ease;
        } & (
            | {
                [k: string]: unknown | undefined;
              }
            | {
                [k: string]: unknown | undefined;
              }
          ) & {
            /**
             * The time of the keyframe is given in seconds of the timeline.
             */
            at: number;
            /**
             * The camera looks at this point of the display frame, or, with a follow target, at the target plus these three offsets.
             *
             * @minItems 3
             * @maxItems 3
             */
            center?: [number, number, number];
            /**
             * The camera looks at this target at every time. Toward or away from a keyframe with a target, the center moves in proportion to the width, so that a point of the picture stays in place. With the ease "through", the center passes the keyframe without a stop instead. (rule `camera-keyframes-3d`)
             */
            follow?:
              | {
                  /**
                   * The target is the body with this id.
                   */
                  body: Id;
                }
              | {
                  /**
                   * The layer is given by its index in the panel, and it is a trajectories layer.
                   */
                  layer: number;
                  /**
                   * The target is the present point of the member with this index.
                   */
                  member: number;
                };
            /**
             * The extent across the panel of the plane through the center that faces the camera is given in units of the display frame after the stretch.
             */
            width: number;
            /**
             * The camera stands at this angle in degrees about its up axis, from the first of the two other axes toward the second.
             */
            azimuth: number;
            /**
             * The camera stands at this angle in degrees above the plane normal to its up axis, and looks down the up axis at 90.
             */
            elevation: number;
            /**
             * The view is at least this high, in the units of the width, so that it is widened on a panel whose shape would cut it.
             */
            height?: number;
            /**
             * The stretch along the up axis is multiplied by this factor, which is 1 by default. At 0 the content is flat. (rule `camera-keyframes-3d`)
             */
            stretch?: number;
            /**
             * On a panel higher than wide, these values take the place of the values of the keyframe.
             */
            portrait?: {
              /**
               * The camera looks at this point of the display frame, or, with a follow target, at the target plus these three offsets.
               *
               * @minItems 3
               * @maxItems 3
               */
              center?: [number, number, number];
              /**
               * The extent across the panel of the plane through the center that faces the camera is given in units of the display frame after the stretch.
               */
              width?: number;
              /**
               * The camera stands at this angle in degrees about its up axis, from the first of the two other axes toward the second.
               */
              azimuth?: number;
              /**
               * The camera stands at this angle in degrees above the plane normal to its up axis, and looks down the up axis at 90.
               */
              elevation?: number;
              /**
               * The view is at least this high, in the units of the width, so that it is widened on a panel whose shape would cut it.
               */
              height?: number;
            };
            /**
             * The view travels to this keyframe from the one before by this ease, and linearly by default. (rule `ease`)
             */
            ease?: Ease;
          },
        ...((
          | {
              [k: string]: unknown | undefined;
            }
          | {
              [k: string]: unknown | undefined;
            }
        ) & {
          /**
           * The time of the keyframe is given in seconds of the timeline.
           */
          at: number;
          /**
           * The camera looks at this point of the display frame, or, with a follow target, at the target plus these three offsets.
           *
           * @minItems 3
           * @maxItems 3
           */
          center?: [number, number, number];
          /**
           * The camera looks at this target at every time. Toward or away from a keyframe with a target, the center moves in proportion to the width, so that a point of the picture stays in place. With the ease "through", the center passes the keyframe without a stop instead. (rule `camera-keyframes-3d`)
           */
          follow?:
            | {
                /**
                 * The target is the body with this id.
                 */
                body: Id;
              }
            | {
                /**
                 * The layer is given by its index in the panel, and it is a trajectories layer.
                 */
                layer: number;
                /**
                 * The target is the present point of the member with this index.
                 */
                member: number;
              };
          /**
           * The extent across the panel of the plane through the center that faces the camera is given in units of the display frame after the stretch.
           */
          width: number;
          /**
           * The camera stands at this angle in degrees about its up axis, from the first of the two other axes toward the second.
           */
          azimuth: number;
          /**
           * The camera stands at this angle in degrees above the plane normal to its up axis, and looks down the up axis at 90.
           */
          elevation: number;
          /**
           * The view is at least this high, in the units of the width, so that it is widened on a panel whose shape would cut it.
           */
          height?: number;
          /**
           * The stretch along the up axis is multiplied by this factor, which is 1 by default. At 0 the content is flat. (rule `camera-keyframes-3d`)
           */
          stretch?: number;
          /**
           * On a panel higher than wide, these values take the place of the values of the keyframe.
           */
          portrait?: {
            /**
             * The camera looks at this point of the display frame, or, with a follow target, at the target plus these three offsets.
             *
             * @minItems 3
             * @maxItems 3
             */
            center?: [number, number, number];
            /**
             * The extent across the panel of the plane through the center that faces the camera is given in units of the display frame after the stretch.
             */
            width?: number;
            /**
             * The camera stands at this angle in degrees about its up axis, from the first of the two other axes toward the second.
             */
            azimuth?: number;
            /**
             * The camera stands at this angle in degrees above the plane normal to its up axis, and looks down the up axis at 90.
             */
            elevation?: number;
            /**
             * The view is at least this high, in the units of the width, so that it is widened on a panel whose shape would cut it.
             */
            height?: number;
          };
          /**
           * The view travels to this keyframe from the one before by this ease, and linearly by default. (rule `ease`)
           */
          ease?: Ease;
        } & (
            | {
                [k: string]: unknown | undefined;
              }
            | {
                [k: string]: unknown | undefined;
              }
          ) & {
            /**
             * The time of the keyframe is given in seconds of the timeline.
             */
            at: number;
            /**
             * The camera looks at this point of the display frame, or, with a follow target, at the target plus these three offsets.
             *
             * @minItems 3
             * @maxItems 3
             */
            center?: [number, number, number];
            /**
             * The camera looks at this target at every time. Toward or away from a keyframe with a target, the center moves in proportion to the width, so that a point of the picture stays in place. With the ease "through", the center passes the keyframe without a stop instead. (rule `camera-keyframes-3d`)
             */
            follow?:
              | {
                  /**
                   * The target is the body with this id.
                   */
                  body: Id;
                }
              | {
                  /**
                   * The layer is given by its index in the panel, and it is a trajectories layer.
                   */
                  layer: number;
                  /**
                   * The target is the present point of the member with this index.
                   */
                  member: number;
                };
            /**
             * The extent across the panel of the plane through the center that faces the camera is given in units of the display frame after the stretch.
             */
            width: number;
            /**
             * The camera stands at this angle in degrees about its up axis, from the first of the two other axes toward the second.
             */
            azimuth: number;
            /**
             * The camera stands at this angle in degrees above the plane normal to its up axis, and looks down the up axis at 90.
             */
            elevation: number;
            /**
             * The view is at least this high, in the units of the width, so that it is widened on a panel whose shape would cut it.
             */
            height?: number;
            /**
             * The stretch along the up axis is multiplied by this factor, which is 1 by default. At 0 the content is flat. (rule `camera-keyframes-3d`)
             */
            stretch?: number;
            /**
             * On a panel higher than wide, these values take the place of the values of the keyframe.
             */
            portrait?: {
              /**
               * The camera looks at this point of the display frame, or, with a follow target, at the target plus these three offsets.
               *
               * @minItems 3
               * @maxItems 3
               */
              center?: [number, number, number];
              /**
               * The extent across the panel of the plane through the center that faces the camera is given in units of the display frame after the stretch.
               */
              width?: number;
              /**
               * The camera stands at this angle in degrees about its up axis, from the first of the two other axes toward the second.
               */
              azimuth?: number;
              /**
               * The camera stands at this angle in degrees above the plane normal to its up axis, and looks down the up axis at 90.
               */
              elevation?: number;
              /**
               * The view is at least this high, in the units of the width, so that it is widened on a panel whose shape would cut it.
               */
              height?: number;
            };
            /**
             * The view travels to this keyframe from the one before by this ease, and linearly by default. (rule `ease`)
             */
            ease?: Ease;
          })[]
      ];
      /**
       * While a toggle is true, the view is at least as wide as this width, e.g. so that distant moons are inside the picture. A camera with a wide has keyframes. (rule `camera-wide`)
       */
      wide?: {
        /**
         * The toggle input with this id has the scope shared.
         */
        input: Id;
        /**
         * This width takes the place of a smaller width of the keyframes, in the same units.
         */
        width: number;
      };
    };
/**
 * A layout node contains one shown panel, splits its area into two parts, or places a panel over its area.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "layout".
 */
export type Layout =
  | {
      /**
       * The kind is "panel".
       */
      kind: 'panel';
      /**
       * The leaf contains the shown panel with this id.
       */
      id: Id;
    }
  | {
      /**
       * The kind is "split".
       */
      kind: 'split';
      /**
       * With "row", the parts are side by side, and with "col" one is above the other.
       */
      dir: 'row' | 'col';
      /**
       * The first part takes this fraction of the area, in (0, 1).
       */
      ratio: number;
      /**
       * The first part is given by this node.
       */
      a: Layout;
      /**
       * The second part is given by this node.
       */
      b: Layout;
      /**
       * The ratio is given by keyframes over the timeline, with values in [0, 1], and a part whose share is 0 is not displayed.
       */
      keyframes?: Keyframes;
    }
  | {
      /**
       * The kind is "inset".
       */
      kind: 'inset';
      /**
       * The area is filled by this node.
       */
      a: Layout;
      /**
       * The leaf that is placed over the area.
       */
      b: {
        /**
         * The kind is "panel".
         */
        kind: 'panel';
        /**
         * The inset contains the shown panel with this id.
         */
        id: Id;
      };
      /**
       * The center of the panel is placed at [fx, fy], the fractions of the width and the height of the area.
       *
       * @minItems 2
       * @maxItems 2
       */
      at: [number, number];
      /**
       * The panel is a square whose side is this fraction of the shorter side of the area, in (0, 1].
       */
      size: number;
      /**
       * On an area higher than wide, these values take the place of the ones of the node.
       */
      portrait?: {
        /**
         * The center of the panel is placed at [fx, fy], the fractions of the width and the height of the area.
         *
         * @minItems 2
         * @maxItems 2
         */
        at?: [number, number];
        /**
         * The panel is a square whose side is this fraction of the shorter side of the area, in (0, 1].
         */
        size?: number;
      };
    };
/**
 * An ease is the way a value travels to a keyframe from the one before: "linear", "smooth", "in", "out", "in-out", "hold", or "through". With "through", the value passes the keyframe without a stop when the next keyframe has this ease too. (rule `ease`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "ease".
 */
export type Ease = 'linear' | 'smooth' | 'in' | 'out' | 'in-out' | 'hold' | 'through';
/**
 * A list of keyframes is written [t, v] or [t, v, ease] each, with the time t in seconds of the timeline. The times are nondecreasing. (rule `keyframes`)
 *
 * @minItems 1
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "keyframes".
 */
export type Keyframes = [
  [number | string, number | string] | [number | string, number | string, number | string],
  ...([number | string, number | string] | [number | string, number | string, number | string])[]
];
/**
 * An opacity is a number in [0, 1] or a keyframed value whose values lie in [0, 1]. (rule `timeline`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "opacity".
 */
export type Opacity = number | Keyframed;
/**
 * A size is a positive number of CSS pixels or a keyframed value whose values are positive. (rule `timeline`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "size".
 */
export type Size = number | Keyframed;
/**
 * An anchor is the place at which a label is written. (rule `label`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "anchor".
 */
export type Anchor =
  | {
      /**
       * The point is given by three coordinates.
       *
       * @minItems 3
       * @maxItems 3
       */
      point: [number, number, number];
      /**
       * The point is given in the frame with this id, and in the display frame by default.
       */
      frame?: Id;
    }
  | {
      /**
       * The member is taken from the set that this query resolves to. (rule `set-query`)
       */
      sets: SetQuery;
      /**
       * The member with this number is followed.
       */
      member: number;
    }
  | {
      /**
       * The place is given as [fx, fy], the fractions of the width from the left and of the height from the top.
       *
       * @minItems 2
       * @maxItems 2
       */
      screen: [number, number];
    };

/**
 * Structure of scene.tys, version 0.6. The rules that this schema cannot express are on the Scene format page of the docs.
 */
export interface Scene {
  /**
   * The format is always the string "tycho-scene". (rule `scene`)
   */
  format: 'tycho-scene';
  /**
   * The version of the scene format is written as "major.minor", e.g. "0.6". (rule `version`)
   */
  version: string;
  /**
   * The features that the scene uses are listed here, so that a runtime that does not implement one rejects the scene. (rule `version`)
   */
  requires?: string[];
  /**
   * The program that wrote the scene is named here, e.g. pytycho with its version.
   */
  generator?: string;
  /**
   * The title of the page is shown at the top of the page and as the title of the document.
   */
  title?: Label;
  /**
   * The colors and the font of the page are given here.
   */
  theme?: Theme;
  /**
   * The frames of the scene are declared here by id, and together they form one tree. (rule `frame`)
   */
  frames: {
    [k: string]: Frame | undefined;
  };
  /**
   * The bodies, i.e. named points such as the primary and the secondary, are declared here by id. (rule `body`)
   */
  bodies?: {
    [k: string]: Body | undefined;
  };
  /**
   * The spheres under a 3d camera are lit from the position of the body with this id. (rule `light`)
   */
  light?: Id;
  /**
   * The trajectory sets of the scene are declared here by id. (rule `trajectory-set`)
   */
  trajectory_sets: {
    [k: string]: TrajectorySet | undefined;
  };
  /**
   * The inputs, i.e. the values that the person at the page can change, are declared here by id. (rule `input`)
   */
  inputs?: {
    [k: string]: Input | undefined;
  };
  /**
   * The clock, i.e. the time of the animation shared by every panel, is described here. (rule `clock`)
   */
  clock: Clock;
  /**
   * The panels that a page may show are declared here by id. (rules `panel` and `parameter-panel`)
   */
  panels: {
    [k: string]: Panel | ParameterPanel | undefined;
  };
  /**
   * The controls are the widgets on the page that set an input or drive the clock. (rule `control`)
   */
  controls?: Control[];
  /**
   * The readouts are the texts on the page that show current values.
   */
  readouts?: Readout[];
  /**
   * The state at the start, with the panels shown and the values of the inputs, is given here. (rule `state`)
   */
  initial: State;
  /**
   * The steps are the named times of the timeline at which a presentation stops. (rule `steps`)
   */
  steps?: {
    /**
     * The step is found by this identifier, which differs from the ids of the other steps. (rule `identifier`)
     */
    id: Id;
    /**
     * The time of the step is given in seconds of the timeline, within one loop. (rule `steps`)
     */
    at: number;
    /**
     * The name of the step may be left out.
     */
    label?: Label;
  }[];
  /**
   * The overlays are texts and legends displayed over the whole panel area rather than in one panel.
   */
  overlays?: Overlay[];
}
/**
 * A frame is a coordinate system, defined against its parent by an origin, a rotation, and a scale. The root frame has none of them. (rule `transform`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "frame".
 */
export interface Frame {
  /**
   * The name shown for the frame does not affect any computation.
   */
  label?: Label;
  /**
   * The three axis titles, e.g. ["x", "y", "z"] or ["C", ["x", {"sub": "0"}], "z"], are static texts.
   *
   * @minItems 3
   * @maxItems 3
   */
  axes?: [StaticText, StaticText, StaticText];
  /**
   * The unit label, e.g. "DU", is appended to the titles of the axes.
   */
  unit?: Label;
  /**
   * The frame is defined against the frame with this id, and only the root frame lacks a parent. (rule `frame`)
   */
  parent?: Id;
  /**
   * The origin of the frame is given in the coordinates of the parent, as three scalars or at a body. It is 0 by default. (rule `origin`)
   */
  origin?:
    | [Scalar, Scalar, Scalar]
    | {
        /**
         * The origin is placed at the body with this id.
         */
        body: Id;
      };
  /**
   * The axes of the frame are turned against those of the parent by an angle about one axis. Without a rotation, the axes are parallel. (rule `transform`)
   */
  rotation?: {
    /**
     * The rotation is made about this axis of the parent.
     */
    axis: 'x' | 'y' | 'z';
    /**
     * The angle is given in radians, in the right-handed sense, so that a point fixed in the parent appears in the frame rotated by this angle. (rule `transform`)
     */
    angle: Scalar;
  };
  /**
   * One parent unit is this many units of the frame. The scale is 1 by default, and it is never zero. (rule `origin`)
   */
  scale?: Scalar;
  /**
   * The frame is the pulsating frame of two bodies, with its x axis from the primary to the secondary, its z axis along r x v, and the distance of the two as its unit. It has no origin, rotation, or scale. (rules `pair-frame` and `pair-frozen`)
   */
  pair?: {
    [k: string]: unknown | undefined;
  } & {
    /**
     * The primary is the body with this id, and it has a trajectory.
     */
    primary: Id;
    /**
     * The secondary is the body with this id, and it has a trajectory.
     */
    secondary: Id;
    /**
     * The mass ratio of the pair places the origin at the barycenter, primary + mu r. It is required without at. (rule `pair-frame`)
     */
    mu?: number;
    /**
     * A value of the first clock channel in the span of the pair, at which the axes and the unit are frozen, with the origin at the primary. (rule `pair-frozen`)
     */
    at?: number;
  };
}
/**
 * An attribute scalar has the value factor * attrs[attr] + offset, where attrs[attr] is the attribute of the trajectory set in context. (rule `context-number`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "attr".
 */
export interface Attr {
  /**
   * The attribute is read by this name from the attrs of the trajectory set in context.
   */
  attr: Name;
  /**
   * The attribute is multiplied by this factor, which is 1 by default.
   */
  factor?: number;
  /**
   * This offset is added after the factor, and it is 0 by default.
   */
  offset?: number;
}
/**
 * A channel scalar has the value of the channel at the sample in context, hence it changes along the trajectory. (rule `context-number`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "channelRef".
 */
export interface ChannelRef {
  /**
   * The channel is read by this name from the trajectory set in context.
   */
  channel: Name;
}
/**
 * A body is a named point, e.g. a primary of the three-body problem. With a radius, it is also a sphere. (rules `body` and `body-radius`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "body".
 */
export interface Body {
  /**
   * This name is shown beside the body.
   */
  label?: Label;
  /**
   * The position of the body is given in the frame with this id. A body with a trajectory is in the frame of its trajectory set by default. (rules `body` and `body-trajectory`)
   */
  frame?: Id;
  /**
   * The position is given by three constant scalars in the frame of the body. (rule `body`)
   */
  position?: Point;
  /**
   * The body moves along the trajectory of index member of the trajectory set with id set, in place of a position. (rule `body-trajectory`)
   */
  trajectory?: {
    /**
     * The trajectory set is the one with this id.
     */
    set: Id;
    /**
     * The trajectory is the one of this index in the set.
     */
    member: number;
  };
  /**
   * "clamp", the default, keeps a body with a trajectory at its first sample before its trajectory starts, and "hidden" hides it. (rule `body-trajectory`)
   */
  before?: 'clamp' | 'hidden';
  /**
   * "clamp", the default, keeps a body with a trajectory at its last sample after its trajectory ends, and "hidden" hides it. (rule `body-trajectory`)
   */
  after?: 'clamp' | 'hidden';
  /**
   * The body is displayed in this color, and in the foreground of the theme by default.
   */
  color?: Color;
  /**
   * A uint8 array of the data container with this name contains a PNG, JPEG, or WebP image, which is displayed in place of the disc of the body.
   */
  image?: Name;
  /**
   * The radius of the sphere of the body is given in the length unit of the frame of the body. (rule `body-radius`)
   */
  radius?: number;
  /**
   * A uint8 array of the data container with this name contains an equirectangular map of the surface as a PNG, JPEG, or WebP image, with longitude 0 at its center and the north pole at its top edge. (rule `body-radius`)
   */
  texture?: Name;
  /**
   * The rings of the body lie in the xy plane of its frame. (rule `body-radius`)
   */
  rings?: {
    /**
     * The radius of the inner edge is given in the length unit of the frame of the body.
     */
    inner: number;
    /**
     * The radius of the outer edge is given in the length unit of the frame of the body, and it is larger than the inner radius.
     */
    outer: number;
    /**
     * A uint8 array of the data container with this name contains a PNG or WebP image of a radial strip from the inner edge on the left to the outer edge on the right, whose alpha is the opacity of the rings.
     */
    texture: Name;
  };
  /**
   * The point of the surface at the center of the portrait, i.e. of the body displayed under a 2d camera, is given by its longitude and latitude. (rule `true-size`)
   */
  portrait?: {
    /**
     * The longitude is given in radians, east positive, and it is 0 by default.
     */
    longitude?: number;
    /**
     * The latitude is given in radians, north positive, and it is 0 by default.
     */
    latitude?: number;
  };
}
/**
 * A trajectory set contains trajectories that share a frame and a meaning, e.g. the members of a family of periodic orbits. (rule `trajectory-set`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "trajectorySet".
 */
export interface TrajectorySet {
  /**
   * The name of the set is written by pytycho and not displayed by the runtime.
   */
  label?: Label;
  /**
   * The positions of the set are given in the frame with this id.
   */
  frame: Id;
  /**
   * The tags label the whole set, each a string value under a name, e.g. "family": "7". A set query finds sets by them. (rule `set-query`)
   */
  tags?: {
    [k: string]: string | undefined;
  };
  /**
   * The attributes are numbers of the whole set, e.g. "mu": 0.01215. (rule `context-number`)
   */
  attrs?: {
    [k: string]: number | undefined;
  };
  /**
   * The number of trajectories in the set is at least 1.
   */
  trajectories: number;
  /**
   * The labels are given one per trajectory in the order of the set, e.g. the names of moons. After a click or a tap on the head of a trajectory, its label is shown beside the head. (rule `trajectory-set`)
   */
  labels?: Label[];
  /**
   * A uint32 array of shape (trajectories + 1,) with this name marks where each trajectory begins in the arrays of the set. Each trajectory has at least two samples. (rule `two-samples`)
   */
  offsets: Name;
  /**
   * A float array of shape (S, 2) or (S, 3) with this name contains the position of every sample in the frame of the set, where S is the total number of samples. (rule `trajectory-set`)
   */
  positions: Name;
  /**
   * The channels are quantities stored at every sample, e.g. the time or the true anomaly, declared here by name. The name @index is reserved. (rule `index-channel`)
   */
  channels?: {
    [k: string]:
      | {
          /**
           * An array of shape (S,) with this name contains one value of the channel per sample.
           */
          array: Name;
          /**
           * How the channel is read between samples, as the definition channelInterp describes.
           */
          interp?: ChannelInterp;
          /**
           * The unit of the channel, as the definition channelUnit describes.
           */
          unit?: ChannelUnit;
        }
      | {
          /**
           * The value of the channel at the first sample of each trajectory.
           */
          start: number;
          /**
           * The change of the channel from one sample to the next, finite and not zero.
           */
          step: number;
          /**
           * How the channel is read between samples, as the definition channelInterp describes.
           */
          interp?: ChannelInterp;
          /**
           * The unit of the channel, as the definition channelUnit describes.
           */
          unit?: ChannelUnit;
        }
      | undefined;
  };
  /**
   * A set is read between two samples along a straight line with "linear", the default, or through the 8 nearest samples with "lagrange-8". (rule `lagrange-8`)
   */
  interpolation?: 'linear' | 'lagrange-8';
  /**
   * The parameters are numbers stored once per trajectory, e.g. the Jacobi constant of each member, declared here by name. The name @index is reserved. (rule `index-channel`)
   */
  parameters?: {
    [k: string]:
      | {
          /**
           * An array of shape (trajectories,) with this name contains one finite value of the parameter per trajectory.
           */
          array: Name;
          /**
           * This name is shown for the parameter, e.g. in the title of a colorbar. The name of the parameter is shown by default.
           */
          label?: Label;
          /**
           * The unit of the parameter is appended to the title of a colorbar over the parameter.
           */
          unit?: Label;
        }
      | undefined;
  };
  /**
   * With true, each trajectory is declared periodic, i.e. its last sample is the first sample again one period later. The default is false. (rule `periodic`)
   */
  periodic?: boolean;
}
/**
 * A declared panel is one picture that a page may show, with a display frame, a camera, a reference trajectory, and layers. (rule `panel`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "panel".
 */
export interface Panel {
  /**
   * This name is shown in the header of the panel, and it is the id of the panel by default.
   */
  label?: Label;
  /**
   * The display frame, in which everything is displayed, is given by a frame id or by an input whose values are frame ids.
   */
  frame: Id | InputRef;
  /**
   * The camera is the way the panel shows the display frame.
   */
  camera?: Camera;
  /**
   * With false, the header of the panel leaves the camera switch out, e.g. for data that have only two dimensions, and with true, the default, it offers the switch. (rule `camera-switch`)
   */
  camera_switch?: boolean;
  /**
   * While the panel is the first shown panel, the clock advances at the playback speed times this number, which is above 0 and 1 by default. (rule `panel-speed`)
   */
  speed?: number;
  /**
   * The reference trajectory of the panel is given here.
   */
  reference: Reference;
  /**
   * The layers are displayed in the order of this list, and a label layer is displayed above the others.
   */
  layers: Layer[];
  /**
   * Every shown panel of this declared panel is faded by this opacity, in [0, 1] or keyframed, and 1 by default.
   */
  opacity?: Opacity;
  /**
   * The camera does not display anything in these fractions of the height or the width of the panel, e.g. to leave room for tick numbers.
   */
  margin?: {
    /**
     * The margin at the top is a fraction of the height of the panel, and 0 by default.
     */
    top?: number;
    /**
     * The margin at the right is a fraction of the width of the panel, and 0 by default.
     */
    right?: number;
    /**
     * The margin at the bottom is a fraction of the height of the panel, and 0 by default.
     */
    bottom?: number;
    /**
     * The margin at the left is a fraction of the width of the panel, and 0 by default.
     */
    left?: number;
  };
}
/**
 * A value is read from an input by its id. (rule `input-scope`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "inputRef".
 */
export interface InputRef {
  /**
   * The value is read from the input with this id. (rule `input`)
   */
  input: Id;
}
/**
 * A keyframed value is the value that its keyframes give at each time of the timeline. (rule `keyframes`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "keyframed".
 */
export interface Keyframed {
  /**
   * The value is given by these keyframes. (rule `keyframes`)
   */
  keyframes: Keyframes;
}
/**
 * A parameter panel plots one parameter against another for the members of trajectory sets, one point per member. (rule `parameter-panel`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "parameterPanel".
 */
export interface ParameterPanel {
  /**
   * The kind is "parameters".
   */
  kind: 'parameters';
  /**
   * This name is shown in the header of the panel, and it is the id of the panel by default.
   */
  label?: Label;
  /**
   * The parameter of the horizontal axis is given by its name or by an input of kind choice whose values are names of parameters.
   */
  x: Name | InputRef;
  /**
   * The parameter of the vertical axis is given by its name or by an input of kind choice whose values are names of parameters.
   */
  y: Name | InputRef;
  /**
   * The axis of each parameter named here is logarithmic, and the list is empty by default.
   */
  log?: Name[];
  /**
   * An axis given here spans this range [lo, hi] at the start and after Reset views, whatever the members are. An axis that is left out follows the members. The parameter of an axis with a range is given by its name.
   */
  range?: {
    /**
     * The range of the horizontal axis is given in the unit of its parameter.
     *
     * @minItems 2
     * @maxItems 2
     */
    x?: [number, number];
    /**
     * The range of the vertical axis is given in the unit of its parameter.
     *
     * @minItems 2
     * @maxItems 2
     */
    y?: [number, number];
  };
  /**
   * The values of the vertical axis below a lower curve and above an upper curve cannot be reached, and this region is shaded. Where a curve is NaN, and beyond the ends of the curves, every value is shaded. The parameter of each axis is given by its name.
   */
  forbidden_region?: {
    /**
     * The array of the data container with this name contains the increasing values of the horizontal axis at which the curves are given.
     */
    x: Name;
    /**
     * The array of the data container with this name contains the lower curve, which may be infinite.
     */
    lower: Name;
    /**
     * The array of the data container with this name contains the upper curve, which may be infinite.
     */
    upper: Name;
  };
  /**
   * The layers are displayed in the order of this list.
   */
  layers: ParameterLayer[];
}
/**
 * A layer of a parameter panel plots every member of the trajectory sets that its set query matches. (rule `parameter-panel`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "parameterLayer".
 */
export interface ParameterLayer {
  /**
   * Every member of every trajectory set that this query matches is plotted.
   */
  sets: SetQuery;
  /**
   * The member that the shared input of kind parameter with this id shows is marked, and a pick of a member sets this input.
   */
  input?: Id;
  /**
   * The points take this fixed color or a colormap over a parameter, and the color of the theme's lines by default.
   */
  color?: Color | ColorByParameter;
  /**
   * With true, the default, the members of each set are joined by a line in the order of their indices.
   */
  line?: boolean;
  /**
   * The members are marked with this marker in the color of the layer, and with a square 3 CSS pixels wide by default.
   */
  marker?: {
    /**
     * The shape is "ring", a ring 8 CSS pixels wide, or "dot", a square whose width is increased from 1 CSS pixel in the whole plot to 3 CSS pixels in a view zoomed in 4 times.
     */
    shape: 'ring' | 'dot';
  };
  /**
   * With true, a colorbar of the layer is shown in the panel, for a layer whose color is a colormap over a parameter. The default is false.
   */
  colorbar?: boolean;
}
/**
 * Each trajectory takes one color from a colormap over a parameter.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "colorByParameter".
 */
export interface ColorByParameter {
  /**
   * The colormap is taken over the parameter with this name, which the set of the layer carries.
   */
  parameter: Name;
  /**
   * The colormap is given, or it is picked by an input of kind choice.
   */
  colormap: Colormap | ColormapByChoice;
  /**
   * This interval of values is mapped onto the colormap. It is the extent of the values over the set by default.
   *
   * @minItems 2
   * @maxItems 2
   */
  range?: [number, number];
  /**
   * The part [a, b] of the colormap onto which the range is mapped lies within [0, 1], and it is [0, 1] by default. With a > b, the colormap is read in reverse.
   *
   * @minItems 2
   * @maxItems 2
   */
  truncate?: [number, number];
}
/**
 * The colormap is picked by the panel's value of an input of kind choice.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "colormapByChoice".
 */
export interface ColormapByChoice {
  /**
   * The colormap is picked by the value of the input of kind choice with this id.
   */
  input: Id;
  /**
   * Every value of the choice, and only these values, is given a colormap.
   */
  map: {
    [k: string]: Colormap | undefined;
  };
}
/**
 * One named preset for a points_2d control.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "points2DPreset".
 */
export interface Points2DPreset {
  /**
   * The choice value that selects this preset.
   */
  id: string;
  /**
   * The display name of the preset.
   */
  label: Label;
  /**
   * The list of [sigma, omega] pole pairs for this preset.
   */
  poles: Points2DValue;
  /**
   * The list of [sigma, omega] zero pairs for this preset, empty by default.
   */
  zeros?: Points2DValue;
  /**
   * The scalar gain for this preset, 1 by default.
   */
  gain?: number;
}
/**
 * A view of a views control is a declared panel and the body that is displayed on its button. (rule `views-control`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "view".
 */
export interface View {
  /**
   * The button shows the declared panel with this id, which has a 3d camera.
   */
  panel: Id;
  /**
   * The button is displayed as the image of the body with this id, or as a disc in the color of a body without an image.
   */
  body: Id;
  /**
   * A long press of the button flips the toggle input with this id, which has the scope shared, and a press shows the view. Either every view and inner view of the control has a toggle or none has. (rule `views-control`)
   */
  toggle?: Id;
  /**
   * The toggles of the control with these ids are false when the control first shows the view, and with it the control keeps the values of its toggles per view. (rule `views-control`)
   */
  off?: Id[];
  /**
   * The inner views of the view, e.g. one per moon of a planet, are given in the order of their buttons. (rule `views-control`)
   *
   * @minItems 1
   */
  views?: [InnerView, ...InnerView[]];
  /**
   * The last entry of the list of the view, which is opened with the last button of its inner views, is a switch, e.g. of the small moons of a planet. A view without inner views may have one too. (rule `views-control`)
   */
  list_toggle?: {
    /**
     * The switch flips the toggle input with this id, which has the scope shared and is not the toggle of a view or an inner view of the control. (rule `views-control`)
     */
    input: Id;
    /**
     * The label of the switch is e.g. "268 small moons".
     */
    label: Label;
  };
}
/**
 * An inner view of a view of a views control is a declared panel and the body that is displayed on its button, and it does not have inner views. (rule `views-control`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "inner_view".
 */
export interface InnerView {
  /**
   * The button shows the declared panel with this id, which has a 3d camera.
   */
  panel: Id;
  /**
   * The button is displayed as the image of the body with this id, or as a disc in the color of a body without an image.
   */
  body: Id;
  /**
   * A long press of the button flips the toggle input with this id, which has the scope shared, and a press shows the view. Either every view and inner view of the control has a toggle or none has. (rule `views-control`)
   */
  toggle?: Id;
  /**
   * The toggles of the control with these ids are false when the control first shows the view, and with it the control keeps the values of its toggles per view. (rule `views-control`)
   */
  off?: Id[];
  /**
   * With true, the inner view is an entry of the list of its view and does not have a round button. The list is opened with the last button of the inner views. (rule `views-control`)
   */
  listed?: boolean;
  /**
   * This short text, e.g. "until 2050", is displayed at the right of the entry of a listed inner view. (rule `views-control`)
   */
  note?: Label;
}
/**
 * A readout is a text that shows current values, read at the reference trajectory.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "readout".
 */
export interface Readout {
  /**
   * With "panel", the readout is shown in each shown panel, and with "caption" it is shown once below the panels.
   */
  place: 'caption' | 'panel';
  /**
   * The text is joined from these parts, without a format string. (rule `timeline-parts`)
   */
  parts: TextPart[];
}
/**
 * The theme gives the colors and the font of the page. A page written by pytycho without colors here is displayed in the dark or the light theme.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "theme".
 */
export interface Theme {
  /**
   * The background color of the page is #000000 by default.
   */
  background?: ColorCode;
  /**
   * The foreground color is used for text, axes, and every line without a color of its own, and it is #d8d8d8 by default.
   */
  foreground?: ColorCode;
  /**
   * The color of the lines of a grid layer is #262626 by default.
   */
  grid?: ColorCode;
  /**
   * A CSS font family is used for every text of the page and of a video.
   */
  font?: string;
  /**
   * The color of the panel area behind the panels and of the gutters between them, on the page and in a video, is a blend of the foreground and the background by default.
   */
  gutter?: ColorCode;
  /**
   * On a page with a light background, each color that is a key here is displayed as its value, e.g. a pale yellow as a darker one.
   */
  light?: {
    [k: string]: ColorCode | undefined;
  };
}
/**
 * The clock is the time of the animation, shared by every panel, so that all panels move together. (rule `clock`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "clock".
 */
export interface Clock {
  /**
   * In mode "fraction", every trajectory runs from its first to its last sample in one loop. In mode "epoch", every trajectory shows the same value of the clock channel. (rule `clock-mode`)
   */
  mode: 'fraction' | 'epoch';
  /**
   * The channels that may be the clock channel are listed here, and the person at the page switches among them with the playback control. (rule `monotone-clock-channel`)
   *
   * @minItems 1
   */
  channels: [Name, ...Name[]];
  /**
   * The text shown for each clock channel is given here, one entry per channel.
   */
  labels?: Label[];
  /**
   * The number of frame indices in one loop is an integer of at least 1. (rule `clock`)
   */
  frame_count: number;
  /**
   * In mode epoch, the clock channel runs through this range [a, b] of values over one loop. (rule `clock-mode`)
   *
   * @minItems 2
   * @maxItems 2
   */
  range?: [number, number];
  /**
   * In mode fraction, one loop covers this many revolutions of every periodic set. The default is 1. (rule `revolutions`)
   */
  revolutions?: number;
  /**
   * The length of one loop is given in seconds at playback speed 1, and it is 8 seconds per revolution by default.
   */
  seconds?: number;
  /**
   * In mode epoch, the shared value of the clock channel is given by keyframes over the timeline, in place of a range. (rule `clock-keyframes`)
   */
  keyframes?: Keyframes;
  /**
   * With "loop", the default, the next loop starts at the end of a loop. With "stop", playback stops there. (rule `steps`)
   */
  end?: 'loop' | 'stop';
}
/**
 * A trail follows the moving point. (rule `trail-wrap`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "trail".
 */
export interface Trail {
  /**
   * The length of the trail is a fraction of the whole loop, or of the span of the trajectory of a body with a trajectory, in (0, 1]. It is a number or keyframed. (rules `panel` and `body-layer`)
   */
  fraction: number | Keyframed;
  /**
   * The width and the opacity fall linearly from the head to these fractions of themselves at the tail.
   */
  taper?: {
    /**
     * The width at the tail is this fraction of the width at the head, in [0, 1], and 0.25 by default.
     */
    width?: number;
    /**
     * The opacity at the tail is this fraction of the opacity at the head, in [0, 1], and 0.35 by default.
     */
    opacity?: number;
  };
}
/**
 * The smooth ceiling clamp applied to surface heights. (rule `surface`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "surfaceClamp".
 */
export interface SurfaceClamp {
  /**
   * The positive height ceiling before smoothing.
   */
  max: number;
  /**
   * The positive smoothing width.
   */
  softness: number;
}
/**
 * The coordinate grid grooves displayed on the surface.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "surfaceGrooves".
 */
export interface SurfaceGrooves {
  /**
   * The grid spacing [dx, dy] in world coordinates.
   *
   * @minItems 2
   * @maxItems 2
   */
  step?: [number, number];
  /**
   * The groove line color.
   */
  color?: Color;
  /**
   * The groove blend strength in [0, 1].
   */
  opacity?: number;
}
/**
 * The causal region of convergence shading on the floor plane.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "surfaceRoc".
 */
export interface SurfaceRoc {
  /**
   * The toggle input controlling whether the ROC shading is shown. (rule `visible`)
   */
  visible?: InputRef;
  /**
   * The shading color of the ROC.
   */
  color?: Color;
  /**
   * The opacity of the ROC fill in [0, 1], or keyframed.
   */
  opacity?: Opacity;
}
/**
 * The continuous and discrete Fourier slices displayed on a rational surface.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "surfaceSlices".
 */
export interface SurfaceSlices {
  /**
   * The continuous Fourier transform or DTFT curtain and top curve.
   */
  continuous?: {
    /**
     * The toggle input controlling whether the continuous slice is shown.
     */
    visible?: InputRef;
    /**
     * The color of the convergent continuous slice.
     */
    color?: Color;
    /**
     * The color of the slice when the causal ROC excludes the slice.
     */
    divergent_color?: Color;
    /**
     * The opacity of the continuous slice in [0, 1], or keyframed.
     */
    opacity?: Opacity;
  };
  /**
   * The discrete Fourier series or DFT stems.
   */
  discrete?: {
    /**
     * The toggle input controlling whether the discrete stems are shown.
     */
    visible?: InputRef;
    /**
     * The sample count N, given as an integer or an input of kind number.
     */
    count?: number | InputRef;
    /**
     * The color of the discrete stems.
     */
    color?: Color;
    /**
     * The opacity of the discrete stems in [0, 1], or keyframed.
     */
    opacity?: Opacity;
  };
  /**
   * With true, slices off sigma > 0 for rational_s or |z| > 1 for rational_z while either slice is visible, and false by default.
   */
  clip?: boolean;
}
/**
 * The live pole and zero markers displayed on the floor plane of a rational surface.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "surfaceMarkers".
 */
export interface SurfaceMarkers {
  /**
   * The toggle input or keyframed opacity controlling marker visibility.
   */
  visible?: InputRef;
  /**
   * The opacity of the floor markers in [0, 1], or keyframed.
   */
  opacity?: Opacity;
}
/**
 * The reference trajectory is the one trajectory that a panel follows, at which the bodies and the readouts of the panel are placed and read.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "reference".
 */
export interface Reference {
  /**
   * The reference trajectory is taken from the set that this query resolves to. (rule `set-query`)
   */
  sets: SetQuery;
  /**
   * The reference trajectory is selected by its number or by an input of kind parameter. (rule `members`)
   */
  member:
    | {
        /**
         * The trajectory with this number, counted from 0, is selected.
         */
        index: number;
      }
    | InputRef;
}
/**
 * A state is everything that the person at the page can change, i.e. the shown panels, the values of the inputs, and the clock channel. (rule `state`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "state".
 */
export interface State {
  /**
   * The values of the shared inputs are given by input id, and an input without a value takes its default. (rule `input-scope`)
   */
  inputs?: {
    [k: string]: number | string | boolean | Points2DValue | undefined;
  };
  /**
   * The clock channel of the state is given here.
   */
  clock: {
    /**
     * The clock channel is the one with this name, one of the channels of the clock. (rule `clock`)
     */
    channel: Name;
  };
  /**
   * The shown panels are given by id, each with its declared panel, its values of the per-panel inputs, and the camera that was chosen for it.
   */
  panels: {
    [k: string]:
      | {
          /**
           * The shown panel shows the declared panel with this id.
           */
          panel: Id;
          /**
           * The camera that was chosen with the camera switch is a 3d camera or a 2d camera of this plane, and the declared camera by default. (rule `camera-switch`)
           */
          camera?: '3d' | 'xy' | 'xz' | 'yz';
          /**
           * The values of the per-panel inputs in this shown panel are given by input id. (rule `input-scope`)
           */
          inputs?: {
            [k: string]: number | string | boolean | Points2DValue | undefined;
          };
        }
      | undefined;
  };
  /**
   * The shown panels are arranged by this tree of layout nodes, which contains each of them once.
   */
  layout: Layout;
}
/**
 * With a layer clock, a layer computes its fractions along in mode epoch by a channel of its own, through a range, keyframes, or the angle of a pair frame. (rule `layer-clock`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "layerClock".
 */
export interface LayerClock {
  /**
   * The fractions along are computed by the channel with this name.
   */
  channel: Name;
  /**
   * The channel runs through this range [a, b] of values over one loop. (rule `clock-mode`)
   *
   * @minItems 2
   * @maxItems 2
   */
  range?: [number, number];
  /**
   * The shared value of the channel is given by keyframes over the timeline. (rule `clock-keyframes`)
   */
  keyframes?: Keyframes;
  /**
   * The shared value of the channel is the angle of the pair frame with this id, which is not frozen, at the shared value of the clock. (rule `pair-angle`)
   */
  frame?: Id;
  /**
   * With frame, the angle is counted from this value of the first clock channel, in the span of the pair, and from the start of the span by default. (rule `pair-angle`)
   */
  since?: number;
}
/**
 * A marker is a shape displayed at a point, as in matplotlib.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "marker".
 */
export interface Marker {
  /**
   * The shape is "disc", the default, "ring", "square", "diamond", "triangle", "star", "cross", "plus", or "soft", a disc that fades from its center to its edge.
   */
  shape?: 'disc' | 'ring' | 'square' | 'diamond' | 'triangle' | 'star' | 'cross' | 'plus' | 'soft';
  /**
   * The width of the shape is given in CSS pixels, or keyframed. It is 0.6 times the size of the text for a legend entry by default.
   */
  size?: Size;
  /**
   * A filled shape is filled with this color, and a ring, a cross, or a plus is stroked with it. It is the foreground of the theme by default.
   */
  color?: Color;
  /**
   * A filled shape is outlined in this color when it is given.
   */
  edge?: Color;
  /**
   * The width of the outline, or of the stroke of a ring, a cross, or a plus, is given in CSS pixels, or keyframed. By default it is 1 for a filled shape with an edge, and a sixth of the size, at least 1, for a ring, a cross, or a plus.
   */
  edge_width?: number | Keyframed;
  /**
   * The opacity is in [0, 1], or keyframed, and 1 by default.
   */
  opacity?: Opacity;
}
/**
 * The marker of a points layer is written in the form of a marker, and its color may also be any color of a trajectories layer.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "pointsMarker".
 */
export interface PointsMarker {
  /**
   * The shape is "disc", the default, "ring", "square", "diamond", "triangle", "star", "cross", "plus", or "soft", a disc that fades from its center to its edge.
   */
  shape?: 'disc' | 'ring' | 'square' | 'diamond' | 'triangle' | 'star' | 'cross' | 'plus' | 'soft';
  /**
   * The width of the shape is given in CSS pixels, or keyframed, and it is 4 by default.
   */
  size?: Size;
  /**
   * A filled shape is filled with this color, and a ring, a cross, or a plus is stroked with it. It is the foreground of the theme by default. A colormap over a parameter colors each member, and a colormap over a channel or a color by thresholds of a channel colors each sample.
   */
  color?: ColorSpec;
  /**
   * A filled shape is outlined in this color when it is given. With a color per member or per sample, the outline is tinted by that color, hence only a black outline keeps its color.
   */
  edge?: Color;
  /**
   * The width of the outline, or of the stroke of a ring, a cross, or a plus, is given in CSS pixels, or keyframed. By default it is 1 for a filled shape with an edge, and a sixth of the size, at least 1, for a ring, a cross, or a plus.
   */
  edge_width?: number | Keyframed;
  /**
   * The opacity is in [0, 1], or keyframed, and 1 by default.
   */
  opacity?: Opacity;
}
/**
 * A box is a rectangle displayed behind a text.
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "box".
 */
export interface Box {
  /**
   * The box is filled with this color, and it is not filled by default.
   */
  fill?: Color;
  /**
   * The box is outlined in this color, and it is not outlined by default.
   */
  edge?: Color;
  /**
   * The width of the outline is given in CSS pixels, and it is 1 by default.
   */
  edge_width?: number;
  /**
   * The box surrounds the text by this many CSS pixels, and by 4 by default.
   */
  pad?: number;
  /**
   * The radius of the corners is given in CSS pixels, and it is 0 by default.
   */
  radius?: number;
  /**
   * The opacity of the box is in [0, 1], and it is 1 by default.
   */
  opacity?: number;
}
/**
 * The number is shown as the calendar date that many days after an epoch, in place of digits, decimals, grouping, and width. (rule `date`)
 *
 * This interface was referenced by `Scene`'s JSON-Schema
 * via the `definition` "calendarDate".
 */
export interface CalendarDate {
  /**
   * The epoch is a date and a time of the proleptic Gregorian calendar in the years 0001 to 9999, written as YYYY-MM-DD, YYYY-MM-DDTHH:MM, or YYYY-MM-DDTHH:MM:SS.
   */
  epoch: string;
  /**
   * The date is shown to the "day", as YYYY-MM-DD, or to the "minute", as YYYY-MM-DD HH:MM, and to the day by default.
   */
  to?: 'day' | 'minute';
}

export const PART_KEYS = {
  scene: ['format', 'version', 'requires', 'generator', 'title', 'theme', 'frames', 'bodies', 'light', 'trajectory_sets', 'inputs', 'clock', 'panels', 'controls', 'readouts', 'initial', 'steps', 'overlays'],
  theme: ['background', 'foreground', 'grid', 'font', 'gutter', 'light'],
  frame: ['label', 'axes', 'unit', 'parent', 'origin', 'rotation', 'scale', 'pair'],
  body: ['label', 'frame', 'position', 'trajectory', 'before', 'after', 'color', 'image', 'radius', 'texture', 'rings', 'portrait'],
  rings: ['inner', 'outer', 'texture'],
  portrait: ['longitude', 'latitude'],
  trajectorySet: ['label', 'frame', 'tags', 'attrs', 'trajectories', 'labels', 'offsets', 'positions', 'channels', 'interpolation', 'parameters', 'periodic'],
  clock: ['mode', 'channels', 'labels', 'frame_count', 'range', 'revolutions', 'seconds', 'keyframes', 'end'],
  panel: ['label', 'frame', 'camera', 'camera_switch', 'speed', 'reference', 'layers', 'opacity', 'margin'],
  parameterPanel: ['kind', 'label', 'x', 'y', 'log', 'range', 'forbidden_region', 'layers'],
  parameterLayer: ['sets', 'input', 'color', 'line', 'marker', 'colorbar'],
} as const;

export const CAMERA_KEYS = {
  '2d': ['kind', 'plane', 'aspect', 'keyframes'],
  '3d': ['kind', 'projection', 'up', 'stretch', 'auto_rotate', 'keyframes', 'wide'],
} as const;

export const LAYER_KEYS = {
  trajectories: ['kind', 'sets', 'members', 'reveal', 'trail', 'head', 'before', 'after', 'read_from', 'fit', 'color', 'opacity', 'width', 'highlight', 'visible', 'clock', 'line', 'group_opacity', 'dash', 'fill'],
  arrow: ['kind', 'sets', 'members', 'vector', 'scale', 'before', 'after', 'color', 'opacity', 'width', 'head', 'visible', 'clock'],
  inset_box: ['kind', 'panel', 'color', 'opacity', 'width', 'dash', 'min_size', 'visible'],
  body: ['kind', 'body', 'trail', 'trail_origins', 'size', 'true_size', 'visible', 'opacity'],
  axes: ['kind', 'span', 'visible', 'ticks', 'size', 'opacity', 'titles'],
  grid: ['kind', 'labels', 'visible', 'opacity'],
  label: ['kind', 'text', 'at', 'offset', 'align', 'baseline', 'size', 'color', 'weight', 'linespacing', 'box', 'opacity', 'max_width', 'leader', 'clock', 'visible'],
  points: ['kind', 'sets', 'members', 'marker', 'reveal', 'before', 'after', 'clock', 'fit', 'opacity', 'visible'],
  morph: ['kind', 'map', 'alpha', 'period', 'terms', 'items', 'opacity', 'visible'],
  surface: ['kind', 'source', 'scale', 'clamp', 'height_scale', 'colormap', 'color_range', 'grooves', 'roc', 'slices', 'markers', 'grow', 'opacity', 'visible'],
  stars: ['kind', 'array', 'frame', 'opacity', 'visible'],
} as const;
