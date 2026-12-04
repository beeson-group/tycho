# Python API

Everything required to build a scene can be imported from `pytycho`, by convention as `import pytycho as ty`.
The methods of `Scene` that declare a frame, a body, a trajectory set, or an input return a handle.
A handle passed to another declaration is written into the document as a reference, i.e. the id of a frame or a body, `{"set": id}`, or `{"input": id}`.
The keys are described in the [scene reference](../reference.md).

## pytycho

```{eval-rst}
.. automodule:: pytycho
   :members:
   :member-order: groupwise
```

## Handles and scalars

The scalars `Channel` and `Attr`, returned by `ty.channel` and `ty.attr`, are read from the sample or the trajectory set being evaluated (rule `sample-context` of the [scene format](../format.md)).

```{eval-rst}
.. automodule:: pytycho.scene
   :members: Frame, Body, Input, Channel, Attr, Rotation
   :member-order: bysource
```

## The data container

`Container` and `ContainerWriter` are documented with the package above.

```{eval-rst}
.. automodule:: pytycho.container
   :members: ContainerWriter, ContainerError, stored_array, DTYPES
   :member-order: bysource
```

## The page

```{eval-rst}
.. automodule:: pytycho.html
   :members: runtime_js
```
